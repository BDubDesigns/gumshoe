import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const KEY = /^[a-z0-9][a-z0-9-]{0,80}$/;

/** One folder per person, one JSON file per document. Names come from ACCESS_CODES, never a request. */
export function createLibrary(root) {
  const folder = (name) => join(root, name);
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
    // Write beside it, then swap in, so a crash never leaves half a chapter.
    async set(name, key, value) {
      await mkdir(folder(name), { recursive: true });
      const tmp = join(folder(name), `.${randomUUID()}.tmp`);
      await writeFile(tmp, JSON.stringify(value));
      await rename(tmp, join(folder(name), `${key}.json`));
    },
  };
}
