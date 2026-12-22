import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { splitBook } from '../public/engine.js';

const CHAPTERS = splitBook(
  'Chapter 1\nMara was thirty when she boarded.\nChapter 2\nMara, forty that spring, left.',
);
const json = { 'content-type': 'application/json' };
let app, url, dir, answer, asked, cookie;

// Stands in for the model: answers by which of the four prompts it was sent.
const kind = (p) =>
  p.startsWith('You are a continuity editor')
    ? 'read'
    : p.startsWith('Below are notes')
      ? 'sheets'
      : p.startsWith('A first pass')
        ? 'verify'
        : 'check';
const REPLY = {
  read: {
    chapters: [1, 2].map((n) => ({
      n,
      people: [{ name: 'Mara', facts: [{ t: 'an age', at: `${n}.1` }] }],
      facts: [],
    })),
  },
  sheets: { people: [{ name: 'Mara', role: 'Traveller' }] },
  check: { flags: [{ kind: 'facts', title: 'Age', why: 'x', a: '2.1', b: '1.1' }], typos: [] },
  verify: { results: [{ n: 1, keep: true, why: 'Thirty, then forty.' }] },
};

const call = async (method, path, body, as = cookie) => {
  const r = await fetch(url + path, {
    method,
    headers: { ...json, cookie: as },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
};
const put = (key, value) => call('PUT', '/api/library/' + key, value);
const library = async () => (await call('GET', '/api/library')).body;
const signIn = async (code) => {
  const r = await fetch(url + '/api/signin', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ code }),
  });
  return r.headers.get('set-cookie').split(';')[0];
};
async function until(ok, what) {
  for (let i = 0; i < 400; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail('timed out waiting for ' + what);
}
async function ended() {
  let s;
  await until(async () => {
    s = (await call('GET', '/api/check')).body;
    return s.state !== 'running';
  }, 'the run to end');
  return s;
}
// Holds back one kind of answer until let go.
function hold(which) {
  let go;
  const gate = new Promise((r) => (go = r));
  answer = async (k) => {
    if (k === which) await gate;
    return REPLY[k];
  };
  return go;
}

const KEY = 'a-long-key-for-reports-only';
async function boot(dailyCalls = 50, reportKey = KEY, reportBook) {
  app = createApp({
    provider: {
      async ask(prompt, { signal, onUsage }) {
        const k = kind(prompt);
        asked.push(k);
        const stopped = new Promise((_, no) =>
          signal.addEventListener('abort', () => no({ code: 'cancelled' })),
        );
        const r = await Promise.race([answer(k), stopped]);
        onUsage({ model: 'fake', in: 100, out: 10 });
        return typeof r === 'string' ? r : JSON.stringify(r);
      },
    },
    codes: 'ann:first-long-code,ben:second-long-code',
    secret: 'test',
    dataDir: dir,
    dailyCalls,
    reportKey,
    reportBook,
  });
  await new Promise((r) => app.listen(0, r));
  url = `http://127.0.0.1:${app.address().port}`;
  cookie = await signIn('first-long-code');
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cc-'));
  asked = [];
  answer = async (k) => REPLY[k];
  await boot();
  for (const c of CHAPTERS) await put('ch-' + c.id, c);
  await put('book', { order: CHAPTERS.map((c) => c.id), notes: '', settled: [], sheets: [] });
});
afterEach(async () => {
  app.close();
  await rm(dir, { recursive: true });
});
const ids = CHAPTERS.map((c) => c.id);

test('a check finishes with nobody watching, and everything is saved', async () => {
  const started = await call('POST', '/api/check', { chapters: ids });
  assert.equal(started.body.state, 'running');
  // No status calls: only the library shows that it carried on.
  await until(async () => (await library())['fl-' + ids[1]], 'results');
  assert.equal((await ended()).state, 'done');
  const d = await library();
  assert.equal(d['fl-' + ids[1]].flags[0].why, 'Thirty, then forty.');
  assert.equal(d['rd-' + ids[0]].hash, CHAPTERS[0].hash);
  assert.equal(d.book.sheets[0].role, 'Traveller');
  assert.deepEqual(asked, ['read', 'sheets', 'check', 'verify']);
});

test('one run per person: pressing again joins it, and nobody else sees it', async () => {
  const go = hold('read');
  const a = (await call('POST', '/api/check', { chapters: ids })).body;
  const b = (await call('POST', '/api/check', { chapters: ids })).body;
  assert.equal(a.id, b.id);
  const ben = await signIn('second-long-code');
  assert.equal((await call('GET', '/api/check', null, ben)).body, null);
  await call('POST', '/api/check/stop', {}, ben);
  go();
  assert.equal((await ended()).state, 'done');
  assert.equal(asked.filter((k) => k === 'read').length, 1);
});

test('stop ends the run and keeps what was finished', async () => {
  hold('check');
  await call('POST', '/api/check', { chapters: ids });
  await until(() => asked.includes('check'), 'the check');
  await call('POST', '/api/check/stop', {});
  assert.equal((await ended()).state, 'stopped');
  answer = async (k) => REPLY[k];
  asked = [];
  await call('POST', '/api/check', { chapters: ids });
  assert.equal((await ended()).state, 'done');
  assert.deepEqual(asked, ['check', 'verify']);
});

test('says why a run failed, and stops at the daily limit', async () => {
  answer = async () => {
    throw { code: 'rate_limited' };
  };
  await call('POST', '/api/check', { chapters: ids });
  assert.equal((await ended()).error, 'rate_limited');
  answer = async () => 'no json here';
  await call('POST', '/api/check', { chapters: ids });
  assert.equal((await ended()).error, 'invalid_json');
  answer = async (k) => REPLY[k];
  await call('POST', '/api/check', { chapters: ['not-a-chapter'] });
  assert.equal((await ended()).error, 'no_chapters');
  assert.equal((await call('POST', '/api/check', { chapters: [] })).status, 400);

  app.close();
  await boot(1);
  await call('POST', '/api/check', { chapters: ids });
  assert.equal((await ended()).error, 'daily_limit');
});

test('character edits made during a run survive it, even from a page that is behind', async () => {
  const go = hold('sheets');
  await call('POST', '/api/check', { chapters: null });
  await until(() => asked.includes('sheets'), 'the sheets');
  const behind = (await library()).book;
  const mine = { name: 'Mara', role: 'Smuggler', edited: true };
  await put('book', { ...behind, notes: 'a twist', sheets: [mine] });
  go();
  assert.equal((await ended()).state, 'done');
  let book = (await library()).book;
  assert.equal(book.notes, 'a twist');
  assert.deepEqual(book.sheets, [mine]);

  // This page never loaded the new sheets. Its save must not wipe them.
  const other = { name: 'Tom', edited: true };
  answer = async (k) =>
    k === 'sheets' ? { people: [{ name: 'Mara' }, { name: 'Ada', role: 'Pilot' }] } : REPLY[k];
  await put('ch-' + ids[0], { ...CHAPTERS[0], hash: 'changed' });
  await call('POST', '/api/check', { chapters: null });
  await ended();
  await put('book', { ...book, notes: 'newer', sheets: [mine, other] });
  book = (await library()).book;
  assert.equal(book.notes, 'newer');
  assert.deepEqual(
    book.sheets.map((s) => [s.name, s.role]),
    [
      ['Mara', 'Smuggler'],
      ['Ada', 'Pilot'],
      ['Tom', undefined],
    ],
  );
});

test('an old page cannot put back results a newer check replaced', async () => {
  await call('POST', '/api/check', { chapters: ids });
  await ended();
  const key = 'fl-' + ids[1];
  const old = (await library())[key];
  assert.equal((await put(key, { ...old, typos: [] })).status, 200);
  await call('POST', '/api/check', { chapters: ids });
  await ended();
  assert.equal((await put(key, old)).status, 409);
  assert.notEqual((await library())[key].run, old.run);
});

test('the report survives a restart, needs its key, and holds nothing from the book', async () => {
  const report = (key) =>
    fetch(url + '/api/report', {
      headers: { cookie, ...(key && { authorization: `Bearer ${key}` }) },
    });
  await call('POST', '/api/check', { chapters: ids });
  await ended();
  answer = async () => 'garbled';
  await call('POST', '/api/check', { chapters: ids });
  await ended();
  app.close();
  await boot();
  assert.equal((await report()).status, 401);
  assert.equal((await report('wrong')).status, 401);

  let text = '';
  await until(async () => {
    text = await (await report(KEY)).text();
    return text.split('"type":"run"').length === 3;
  }, 'both runs to be noted');
  const r = JSON.parse(text);
  assert.deepEqual(r.books.ann, { chapters: 2, read: 2, checked: 2, running: false });
  assert.deepEqual(r.books.ben, { chapters: 0, read: 0, checked: 0, running: false });
  const { day, ...sum } = r.days[0];
  assert.match(day, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual(sum, { who: 'ann', calls: 5, failed: 1, in: 500, out: 50 });
  const steps = r.latest.filter((e) => e.type === 'call').map((e) => e.step);
  assert.deepEqual(steps, ['read', 'sheets', 'check', 'check', 'check']);
  const runs = r.latest.filter((e) => e.type === 'run').map((e) => [e.state, e.error]);
  assert.deepEqual(runs, [
    ['done', undefined],
    ['failed', 'invalid_json'],
  ]);
  assert.doesNotMatch(text, /Mara|boarded|Thirty|Age/);

  for (const off of [undefined, 'short']) {
    app.close();
    await boot(50, off ?? '');
    assert.equal((await report(off)).status, 401);
  }
});

test('the report key reads only the one book it was given, and changes nothing', async () => {
  const go = (path, { method = 'GET', key = KEY, body } = {}) =>
    fetch(url + path, { method, body, headers: { ...json, authorization: `Bearer ${key}` } });
  assert.equal((await go('/api/report/book')).status, 404); // not shared unless set
  const ben = await signIn('second-long-code');
  await call('PUT', '/api/library/ch-secret', { paras: ['Private to Ben.'] }, ben);

  app.close();
  await boot(50, KEY, 'nobody');
  assert.equal((await go('/api/report/book')).status, 404);
  app.close();
  await boot(50, KEY, 'ann');
  assert.equal((await go('/api/report/book', { key: 'wrong' })).status, 401);
  for (const path of ['/api/report/book', '/api/report/book?name=ben']) {
    const text = await (await go(path)).text();
    assert.deepEqual(JSON.parse(text)['ch-' + ids[0]], CHAPTERS[0]);
    assert.doesNotMatch(text, /Private to Ben/);
  }
  assert.equal((await go('/api/report/book/ben')).status, 401);
  assert.equal((await go('/api/library')).status, 401);
  assert.equal((await go('/api/library/book', { method: 'PUT', body: '{}' })).status, 401);
  assert.equal((await go('/api/check', { method: 'POST', body: '{}' })).status, 401);
});
