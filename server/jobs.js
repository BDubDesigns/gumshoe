import { randomUUID } from 'node:crypto';
import * as Engine from '../public/engine.js';
import { isRead, mergeSheets, openBook } from '../public/book.js';

/**
 * Runs checks here rather than in the page, so they carry on when a phone switches apps, locks or
 * closes the tab. One run per person. Work is saved as it finishes; a restart ends the run, and
 * the next one picks up from what was saved.
 */
export function createJobs(library, ask, note) {
  const jobs = new Map(); // name -> the latest run

  // "rev" goes up after each save, so the page knows when to fetch the book again.
  const view = (job) =>
    job && {
      id: job.id,
      state: job.state,
      rev: job.rev,
      text: job.text,
      n: job.n,
      of: job.of,
      chapters: job.chapters,
      error: job.error,
    };

  async function work(name, job) {
    const { signal } = job.stop;
    const model = { ask: (prompt) => ask(name, prompt, signal, { run: job.id, step: job.step }) };
    const step = (text, n, of) => Object.assign(job, { text, n, of });
    const load = async () => openBook(await library.all(name));
    const save = async (key, value) => {
      await library.set(name, key, value);
      job.rev++;
    };

    const start = await load();
    const all = start.chapters;
    const order = all.map((c) => c.id);
    const wanted = job.chapters && all.filter((c) => job.chapters.includes(c.id));
    if (!all.length || wanted?.length === 0) throw { code: 'no_chapters' };

    const todo = all.filter((c) => !isRead(start, c));
    if (todo.length) {
      job.step = 'read';
      let n = 0;
      step(`Reading ${label(todo)}…`, 0, todo.length);
      await pool(Engine.batches(todo, 20000), async (list) => {
        const got = await Engine.read(model, list, order, start.notes);
        for (const r of got) await save('rd-' + r.id, r);
        n += list.length;
        step(`Read ${n} of ${todo.length} chapters…`, n, todo.length);
        if (got.length < list.length) throw { code: 'invalid_json' };
      });
    }
    if (todo.length || !start.sheets.length) {
      job.step = 'sheets';
      step('Writing character sheets…', 1, 1);
      const fresh = await Engine.makeSheets(model, readings(await load(), all), order);
      // Merged into the book as it is now: the author may have edited it during the wait.
      await library.update(name, 'book', (book = {}) => ({
        ...book,
        sheets: mergeSheets(fresh, book.sheets || []),
        cast: job.id,
      }));
      job.rev++;
    }
    if (!wanted) return;
    job.step = 'check';

    let n = 0;
    step(`Checking ${label(wanted)}…`, 0, wanted.length);
    await pool(Engine.batches(wanted, 36000), async (list) => {
      const book = await load();
      const sheets = book.sheets.filter((s) => !s.gone);
      const known = readings(book, all);
      const r = await Engine.check(model, list, all, known, sheets, book.notes, book.settled);
      const settled = new Set((await load()).settled.map((s) => s.id));
      for (const c of list)
        await save('fl-' + c.id, {
          hash: c.hash,
          run: job.id,
          flags: r.flags.filter((f) => f.a.ch === c.id && !settled.has(f.id)),
          typos: r.typos.filter((t) => t.ch === c.id),
          dropped: r.dropped,
        });
      n += list.length;
      step(`Checked ${n} of ${wanted.length} chapters…`, n, wanted.length);
    });
  }

  return {
    status: (name) => view(jobs.get(name)) ?? null,
    stop: (name) => jobs.get(name)?.stop.abort(),
    /** chapters: ids to check, or null to only read the book and write the character sheets. */
    start(name, chapters) {
      const now = jobs.get(name);
      if (now?.state === 'running') return view(now);
      const job = {
        id: randomUUID(),
        state: 'running',
        rev: 0,
        text: 'Starting…',
        n: 0,
        of: 1,
        chapters,
        stop: new AbortController(),
      };
      jobs.set(name, job);
      const began = Date.now();
      const ended = () =>
        note({
          type: 'run',
          who: name,
          run: job.id,
          state: job.state,
          error: job.error,
          chapters: chapters?.length ?? 0,
          ms: Date.now() - began,
        });
      work(name, job)
        .then(
          () => {
            job.state = 'done';
          },
          (e) => {
            job.state = job.stop.signal.aborted ? 'stopped' : 'failed';
            job.error = e instanceof Error ? 'failed' : e?.code || 'failed';
            if (e instanceof Error) console.error(e);
          },
        )
        .then(ended);
      return view(job);
    },
  };
}

const label = (chs) => (chs.length === 1 ? chs[0].name : chs.length + ' chapters');
const readings = (book, chs) => chs.map((c) => book.readings[c.id]).filter(Boolean);

// Two at a time. The first failure stops the rest; finished parts are already saved.
async function pool(items, fn) {
  let i = 0,
    err = null;
  const lane = async () => {
    while (i < items.length && !err) {
      const x = items[i++];
      try {
        await fn(x);
      } catch (e) {
        err ||= e;
      }
    }
  };
  await Promise.all([lane(), lane()]);
  if (err) throw err;
}
