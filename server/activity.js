import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * A record of model calls and runs, kept with the books so it outlives deploys, unlike the
 * container's logs. Counts and names only: never a word of anyone's book.
 */
export function createActivity(root) {
  // The dot keeps it apart from the folders, which are named after people.
  const file = join(root, '.activity.jsonl');
  return {
    /** Never rejects: failing to take a note mustn't stop a check. */
    async add(entry) {
      try {
        await mkdir(root, { recursive: true });
        await appendFile(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
      } catch (e) {
        console.error('activity:', e.code);
      }
    },
    async summary(latest = 100) {
      const text = await readFile(file, 'utf8').catch((e) => {
        if (e.code === 'ENOENT') return '';
        throw e;
      });
      const all = text.split('\n').flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return []; // blank, or cut short by a restart
        }
      });
      const days = {};
      for (const e of all) {
        if (e.type !== 'call') continue;
        const day = e.at.slice(0, 10);
        const d = (days[`${day} ${e.who}`] ??= {
          day,
          who: e.who,
          calls: 0,
          failed: 0,
          in: 0,
          out: 0,
        });
        d.calls++;
        if (e.error) d.failed++;
        d.in += e.in || 0;
        d.out += e.out || 0;
      }
      return { days: Object.values(days), latest: all.slice(-latest) };
    },
  };
}
