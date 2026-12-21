import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { parseCodes } from '../server/auth.js';
import { parseReply } from '../server/parse-json.js';

let app, url, dir, answer;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cc-'));
  app = createApp({
    provider: { ask: (...a) => answer(...a) },
    codes: 'ann:first-long-code,ben:second-long-code',
    secret: 'test',
    dataDir: dir,
    dailyCalls: 3,
    beat: 5,
  });
  await new Promise((r) => app.listen(0, r));
  url = `http://127.0.0.1:${app.address().port}`;
});
after(async () => {
  app.close();
  await rm(dir, { recursive: true });
});

const json = { 'content-type': 'application/json' };
const signIn = async (code, extra = {}) => {
  const r = await fetch(url + '/api/signin', {
    method: 'POST',
    headers: { ...json, ...extra },
    body: JSON.stringify({ code }),
  });
  return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0] };
};
const ask = async (cookie, prompt = 'hi') =>
  (
    await fetch(url + '/api/ask', {
      method: 'POST',
      headers: { ...json, cookie },
      body: JSON.stringify({ prompt }),
    })
  ).json();

test('refuses to start without strong access codes', () => {
  assert.throws(() => parseCodes(''));
  assert.throws(() => parseCodes('ann:short'));
  assert.throws(() => parseCodes('../x:long-enough-code'));
});

test('nothing works signed out or with a forged cookie', async () => {
  const { cookie } = await signIn('first-long-code');
  const forged = cookie.replace('ann', 'ben');
  for (const c of ['', forged, cookie.slice(0, -2) + 'xx'])
    for (const [m, p] of [
      ['GET', '/api/me'],
      ['GET', '/api/library'],
      ['POST', '/api/ask'],
      ['PUT', '/api/library/book'],
    ])
      assert.equal((await fetch(url + p, { method: m, headers: { cookie: c } })).status, 401);
});

test('locks out guessing, by address', async () => {
  const from = { 'x-forwarded-for': '1.1.1.1, 9.9.9.9' };
  for (let i = 0; i < 10; i++) assert.equal((await signIn('wrong', from)).status, 401);
  assert.equal((await signIn('first-long-code', from)).status, 429);
  assert.equal((await signIn('first-long-code')).status, 200);
});

test('each person only sees their own book', async () => {
  const ann = (await signIn('first-long-code')).cookie;
  const ben = (await signIn('second-long-code')).cookie;
  const put = (key, cookie) =>
    fetch(url + '/api/library/' + key, {
      method: 'PUT',
      headers: { ...json, cookie },
      body: '{"a":1}',
    });
  assert.equal((await put('ch-one', ann)).status, 200);
  assert.equal((await put('..%2Fben%2Fbook', ann)).status, 400);
  const all = async (cookie) => (await fetch(url + '/api/library', { headers: { cookie } })).json();
  assert.deepEqual(await all(ann), { 'ch-one': { a: 1 } });
  assert.deepEqual(await all(ben), {});
});

test('answers, survives slow replies, passes errors on and stops at the daily limit', async () => {
  const { cookie } = await signIn('second-long-code');
  answer = () => new Promise((r) => setTimeout(r, 40, 'Here:\n```json\n{"ok":1}\n```'));
  assert.deepEqual(await ask(cookie), { value: { ok: 1 } });
  answer = async () => {
    throw { code: 'rate_limited' };
  };
  assert.deepEqual(await ask(cookie), { error: 'rate_limited' });
  answer = async () => 'no json here';
  assert.deepEqual(await ask(cookie), { error: 'invalid_json' });
  assert.deepEqual(await ask(cookie), { error: 'daily_limit' });
});

test('serves the page and nothing outside it', async () => {
  for (const p of ['/', '/app.js', '/vendor/mammoth.js', '/healthz'])
    assert.equal((await fetch(url + p)).status, 200);
  for (const p of ['/package.json', '/.env', '/..%2f.env', '/server/index.js'])
    assert.equal((await fetch(url + p)).status, 404);
});

test('reads JSON with a sentence around it', () => {
  assert.deepEqual(parseReply('Sure. {"a":[1]} Done.'), { a: [1] });
  assert.throws(() => parseReply('nope'));
});
