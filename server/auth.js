import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const DAYS = 60;
const sha = (s) => createHash('sha256').update(s).digest();

/** "ann:some-long-code,ben:another-long-code" -> Map(name -> hashed code) */
export function parseCodes(text = '') {
  const people = new Map();
  for (const part of text.split(',').map((s) => s.trim())) {
    if (!part) continue;
    const at = part.indexOf(':');
    const name = part.slice(0, at).trim().toLowerCase();
    const code = part.slice(at + 1).trim();
    if (at < 1 || !/^[a-z0-9-]{1,30}$/.test(name))
      throw new Error('ACCESS_CODES must look like name:code,name:code');
    if (code.length < 12) throw new Error(`The access code for ${name} must be 12+ characters`);
    people.set(name, sha(code));
  }
  if (!people.size)
    throw new Error('Set ACCESS_CODES. Without it anyone could spend your API key.');
  return people;
}

/** For the owner's tools: checks "Authorization: Bearer <key>". Off unless the key is a long one. */
export function keyCheck(key = '') {
  if (key && key.length < 24) console.error('REPORT_KEY is off: it needs 24+ characters');
  const want = key.length >= 24 && sha(`Bearer ${key}`);
  return (header = '') => !!want && timingSafeEqual(want, sha(header));
}

/** Signed cookies: nothing to store, and changing a secret signs everyone out. */
export function createAuth(codes, secret) {
  const people = parseCodes(codes);
  const sign = (s) => createHmac('sha256', secret).update(s).digest('base64url');
  const tries = new Map(); // address -> failed attempts in the current window

  return {
    names: [...people.keys()],
    /** Returns a name, null for a wrong code, or 'wait' after too many wrong ones. */
    check(code, address, now = Date.now()) {
      const t = tries.get(address);
      if (t && now - t.at > 15 * 60e3) tries.delete(address);
      if ((tries.get(address)?.n ?? 0) >= 10) return { wait: true };
      const given = sha(String(code));
      let name = null;
      for (const [who, hash] of people) if (timingSafeEqual(hash, given)) name = who;
      if (!name) tries.set(address, { n: (tries.get(address)?.n ?? 0) + 1, at: t?.at ?? now });
      return { name };
    },
    cookie(name, now = Date.now()) {
      const body = `${name}.${now + DAYS * 864e5}`;
      return `session=${body}.${sign(body)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${DAYS * 86400}`;
    },
    clear: 'session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0',
    who(header = '', now = Date.now()) {
      const m = header.match(/(?:^|;\s*)session=([a-z0-9-]+)\.(\d+)\.([\w-]+)/);
      if (!m) return null;
      const want = Buffer.from(sign(`${m[1]}.${m[2]}`));
      const got = Buffer.from(m[3]);
      if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
      return +m[2] > now && people.has(m[1]) ? m[1] : null;
    },
  };
}
