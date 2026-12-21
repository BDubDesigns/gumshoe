import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import { createAuth } from './auth.js';
import { createJobs } from './jobs.js';
import { createLibrary } from './library.js';
import { parseReply } from './parse-json.js';
import { mergeSheets } from '../public/book.js';

const PUBLIC = join(import.meta.dirname, '..', 'public');
const MAMMOTH = createRequire(import.meta.url).resolve('mammoth/mammoth.browser.min.js');
const FILES = [
  'index.html',
  'app.js',
  'book.js',
  'checker.js',
  'engine.js',
  'session.js',
  'store.js',
];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const MAX_BODY = 4 * 1024 * 1024;

export function createApp({ provider, codes, secret, dataDir, dailyCalls = 150 }) {
  const auth = createAuth(codes, secret);
  const library = createLibrary(dataDir);
  const jobs = createJobs(library, ask);
  const used = new Map(); // "name day" -> model calls so far; resets if the server restarts

  const reply = (res, status, value, extra = {}) => {
    res.writeHead(status, {
      ...HEADERS,
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...extra,
    });
    res.end(JSON.stringify(value));
  };

  async function body(req) {
    // A cross-site form can't send this type, which with SameSite=Strict shuts out forged requests.
    if (!/^application\/json/.test(req.headers['content-type'] || '')) throw { status: 415 };
    const parts = [];
    let size = 0;
    for await (const p of req) {
      size += p.length;
      if (size > MAX_BODY) throw { status: 413 };
      parts.push(p);
    }
    try {
      return JSON.parse(Buffer.concat(parts).toString('utf8'));
    } catch {
      throw { status: 400 };
    }
  }

  async function ask(name, prompt, signal) {
    if (signal.aborted) throw { code: 'cancelled' };
    const day = `${name} ${new Date().toISOString().slice(0, 10)}`;
    for (const k of used.keys()) if (!k.endsWith(day.slice(-10))) used.delete(k);
    if ((used.get(day) ?? 0) >= dailyCalls) throw { code: 'daily_limit' };
    used.set(day, (used.get(day) ?? 0) + 1);
    return parseReply(await provider.ask(prompt, { signal }));
  }

  // The page may be holding a copy from before a run's latest save. Its edits still count, but
  // they mustn't bring the old version back.
  const fromPage = (key, sent) => (saved) => {
    if (key.startsWith('fl-') && saved && saved.run !== sent?.run) throw { status: 409 };
    if (key === 'book' && saved?.cast && saved.cast !== sent?.cast)
      return {
        ...sent,
        sheets: mergeSheets(saved.sheets || [], sent?.sheets || []),
        cast: saved.cast,
      };
    return sent;
  };

  async function handle(req, res) {
    const path = new URL(req.url, 'http://x').pathname;
    const route = `${req.method} ${path}`;
    if (route === 'GET /healthz') return reply(res, 200, { ok: true });

    if (req.method === 'GET' && !path.startsWith('/api/')) {
      const name = path === '/' ? 'index.html' : path.slice(1);
      const file =
        path === '/vendor/mammoth.js' ? MAMMOTH : FILES.includes(name) && join(PUBLIC, name);
      if (!file) return reply(res, 404, { error: 'not_found' });
      const data = await readFile(file);
      res.writeHead(200, {
        ...HEADERS,
        'content-type': TYPES[extname(file)],
        'cache-control': 'no-cache',
      });
      return res.end(data);
    }

    if (route === 'POST /api/signin') {
      const { code } = await body(req);
      // The proxy in front adds the real address last; anything before it can be made up.
      const from =
        req.headers['x-forwarded-for']?.split(',').at(-1).trim() || req.socket.remoteAddress;
      const r = auth.check(code, from);
      if (r.wait) return reply(res, 429, { error: 'wait' });
      if (!r.name) return reply(res, 401, { error: 'wrong_code' });
      return reply(res, 200, { name: r.name }, { 'set-cookie': auth.cookie(r.name) });
    }

    const name = auth.who(req.headers.cookie);
    if (!name) return reply(res, 401, { error: 'signed_out' });
    if (route === 'GET /api/me') return reply(res, 200, { name });
    if (route === 'POST /api/signout') return reply(res, 200, {}, { 'set-cookie': auth.clear });
    if (route === 'GET /api/check') return reply(res, 200, jobs.status(name));
    if (route === 'POST /api/check') {
      const { chapters = null } = await body(req);
      if (chapters !== null && !(Array.isArray(chapters) && chapters.length)) throw { status: 400 };
      return reply(res, 200, jobs.start(name, chapters));
    }
    if (route === 'POST /api/check/stop') {
      jobs.stop(name);
      return reply(res, 200, jobs.status(name));
    }
    if (route === 'GET /api/library') return reply(res, 200, await library.all(name));
    const key = path.match(/^\/api\/library\/([^/]+)$/)?.[1];
    if (key && req.method === 'PUT') {
      if (!library.validKey(key)) throw { status: 400 };
      await library.update(name, key, fromPage(key, await body(req)));
      return reply(res, 200, {});
    }
    return reply(res, 404, { error: 'not_found' });
  }

  return createServer((req, res) =>
    handle(req, res).catch((e) => {
      if (!e?.status) console.error(e);
      if (!res.headersSent) reply(res, e?.status || 500, { error: 'failed' });
      else res.end();
    }),
  );
}
