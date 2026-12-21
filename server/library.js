import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const KEY = /^[a-z0-9][a-z0-9-]{0,80}$/;

/** One folder per person, one JSON file per document. Names come from ACCESS_CODES, never a request. */
export function createLibrary(root) {
  const folder = (name) => join(root, name);
  const lines = new Map(); // name -> their last write, so changes to a document never overlap
  return {
    validKey: (key) => KEY.test(key),
    async all(name) {
      const files = await readdir(folder(name)).catch((e) => {
        if (e.code === 'ENOENT') return [];
        throw e;
      });
      const docs = files.filter((f) => f.endsWith('.json') && KEY.test(f.slice(0, -5)));
      const read = async (f) => [
        f.slice(0, -5),
        JSON.parse(await readFile(join(folder(name), f), 'utf8')),
      ];
      return Object.fromEntries(await Promise.all(docs.map(read)));
    },
    set: (name, key, value) => update(name, key, () => value),
    update,
  };

  /** Replaces a document with change(what's saved now, or undefined). If that throws, nothing is saved. */
  function update(name, key, change) {
    const next = (lines.get(name) || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const file = join(folder(name), `${key}.json`);
        const saved = await readFile(file, 'utf8').catch((e) => {
          if (e.code !== 'ENOENT') throw e;
        });
        const value = change(saved && JSON.parse(saved));
        // Write beside it, then swap in, so a crash never leaves half a chapter.
        await mkdir(folder(name), { recursive: true });
        const tmp = join(folder(name), `.${randomUUID()}.tmp`);
        await writeFile(tmp, JSON.stringify(value));
        await rename(tmp, file);
      });
    lines.set(name, next);
    return next;
  }
}
