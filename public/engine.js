// The checker itself. No page code and no model code in here, so it runs in the browser and in
// the tests alike. A "model" is anything with ask(prompt, opts) that resolves to parsed JSON.
const NUM =
  'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|(?:twenty|thirty|forty|fifty)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?';
const HEAD = new RegExp(
  `^(prologue|epilogue|interlude|(?:chapter|part)\\s+(?:\\d+|[ivxlc]+|${NUM}))\\b[\\s:.\\-–—]*(.*)$`,
  'i',
);

const hash = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};
const words = (s) =>
  s
    .toLowerCase()
    .replace(/[’']/g, '')
    .match(/[a-z0-9]+/g) || [];
const plain = (s) =>
  s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();

// Raw text -> chapters. Text before the first heading (title page) is dropped.
function splitBook(text, fallback) {
  const lines = text
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l && l !== '[]');
  const out = [];
  let cur = null;
  for (const l of lines) {
    const m = l.length < 80 && l.match(HEAD);
    if (m) {
      cur = {
        name: m[1].replace(/\s+/g, ' ').replace(/^\w/, (c) => c.toUpperCase()),
        title: m[2].replace(/^["“]|["”]$/g, ''),
        paras: [],
      };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    if (!cur.title && !cur.paras.length && /^["“][^"”]{2,60}["”]$/.test(l)) {
      cur.title = l.slice(1, -1);
      continue;
    }
    if (/^[*\s_-]{3,}$/.test(l)) continue;
    cur.paras.push(l);
  }
  if (!out.length && lines.length)
    out.push({ name: fallback || 'Chapter', title: '', paras: lines });
  return out
    .filter((c) => c.paras.length)
    .map((c) => {
      const id = words(c.name).join('-') || 'chapter';
      return {
        ...c,
        id,
        hash: hash(c.paras.join('\n')),
        words: c.paras.reduce((n, p) => n + p.split(' ').length, 0),
      };
    });
}

// Leftover text: the same sentence pasted twice near itself. Plain code, no model.
function findRepeats(ch) {
  const sents = [];
  ch.paras.forEach((p, i) =>
    (p.match(/[^.!?…]+[.!?…]+["”']?|[^.!?…]+$/g) || []).forEach((s) => {
      const w = words(s);
      if (w.length >= 6) sents.push({ p: i + 1, s: s.trim(), set: new Set(w), n: w.length });
    }),
  );
  const hits = [];
  for (let i = 0; i < sents.length; i++)
    for (let j = i + 1; j < sents.length && j < i + 25; j++) {
      const a = sents[i],
        b = sents[j];
      let same = 0;
      if (a.p === b.p) continue;
      a.set.forEach((w) => b.set.has(w) && same++);
      const score = same / (a.set.size + b.set.size - same);
      if (score >= 0.62)
        hits.push({
          kind: 'leftover',
          title: 'Same line twice',
          why: 'These two lines are nearly the same and close together. One may be left over from an edit.',
          a: { ch: ch.id, p: a.p, q: a.s },
          b: { ch: ch.id, p: b.p, q: b.s },
        });
    }
  return hits;
}

function batches(chs, max) {
  const out = [];
  let cur = [],
    n = 0;
  for (const c of chs) {
    const len = c.paras.join('\n').length;
    if (cur.length && n + len > max) {
      out.push(cur);
      cur = [];
      n = 0;
    }
    cur.push(c);
    n += len;
  }
  if (cur.length) out.push(cur);
  return out;
}

const numbered = (c, n) =>
  `## ${n} = ${c.name}${c.title ? `, "${c.title}"` : ''}\n` +
  c.paras.map((p, i) => `[${n}.${i + 1}] ${p}`).join('\n');

function readPrompt(list, order, notes) {
  const max = Math.max(12, Math.min(45, Math.floor(1300 / order.length)));
  return `You are a continuity editor taking notes on a novel. For each chapter below, record what a careful reader would need later to notice a contradiction.

Return only JSON:
{"chapters":[{"n":3,"people":[{"name":"full name","also":["other names used"],"facts":[{"t":"short fact","at":"3.12"}]}],"facts":[{"t":"short fact","at":"3.40"}]}]}

"people": looks, age, job, history, family, habits, likes, hates, strengths, weaknesses, way of speaking. Only what the text shows.
"facts": at most ${max} per chapter, each under 25 words, most checkable first. Prefer:
- dates, days, times, durations, "X years ago", order of events
- places and layout (house or apartment, floor, street), weather and season
- objects: material, colour, who has them, where they were found
- exactly what each witness or suspect SAID they saw, did, or told someone
- who learns what, and when; what is still unknown to whom
- numbers, ranks, spellings of names
Record the text as written, even if it looks wrong. Do not explain or judge. "at" is the bracketed tag of the paragraph.
${notes ? `\nThe author's own notes on the book:\n${notes}\n` : ''}
${list.map((c) => numbered(c, order.indexOf(c.id) + 1)).join('\n\n')}`;
}

function sheetsPrompt(readings, order) {
  const lines = readings.flatMap((r) =>
    (r.people || []).map(
      (p) =>
        `${p.name}${p.also?.length ? ` (also: ${p.also.join(', ')})` : ''}: ${p.facts.map((f) => `${f.t} [${order.indexOf(r.id) + 1}.${f.p}]`).join('; ')}`,
    ),
  );
  return `Below are notes on the people in a novel, taken chapter by chapter. Merge them into one character sheet per person who matters to the story (at most 14, most important first). Merge two names only if the notes say they are the same person.

Return only JSON:
{"people":[{"name":"","role":"one line","looks":"","traits":"","likes":"","hates":"","strengths":"","weaknesses":""}]}

Short plain phrases separated by semicolons. Use "" when the notes don't say; never invent. If the notes disagree with each other, write both and say which chapter.

${lines.join('\n')}`;
}

const sheetText = (s) =>
  `${s.name}: ` +
  ['role', 'looks', 'traits', 'likes', 'hates', 'strengths', 'weaknesses']
    .filter((k) => s[k])
    .map((k) => `${k}: ${s[k]}`)
    .join(' | ');

function checkPrompt(list, readings, sheets, order, notes, settled) {
  const here = new Set(list.map((c) => c.id));
  let ledger = readings
    .filter((r) => !here.has(r.id))
    .flatMap((r) => {
      const n = order.indexOf(r.id) + 1;
      return [
        ...(r.facts || []).map((f) => `[${n}.${f.p}] ${f.t}`),
        ...(r.people || []).flatMap((p) => p.facts.map((f) => `[${n}.${f.p}] ${p.name}: ${f.t}`)),
      ];
    });
  const text = list.map((c) => numbered(c, order.indexOf(c.id) + 1)).join('\n\n');
  while (ledger.join('\n').length + text.length > 200000)
    ledger = ledger.filter((_, i) => i % 5 !== 4);
  return `You are the continuity checker for a novelist. Compare the chapters at the end with each other, with the notes from the rest of the book, and with the character sheets. Point out mistakes. Never rewrite, never score, never comment on style or quality.

Return only JSON:
{"flags":[{"kind":"facts","title":"under 9 words","why":"one or two plain sentences","a":"7.12","aq":"exact words copied from 7.12","b":"3.40"}],"typos":[{"at":"7.3","q":"exact words","note":"what looks wrong"}]}

"kind" is one of:
- "facts": two places cannot both be true (ages, names, objects, places, what someone said earlier)
- "timeline": dates, durations, order of events or season don't fit
- "knows": someone knows or refers to something the book never shows them learning
- "character": a person acts against their sheet with nothing in the story to explain it
- "leftover": a passage repeated in slightly different words, or a scene fragment left over from an edit
"a" must be a paragraph in the chapters below. "b" is the other place, there or in the notes.

Rules:
- Both places must really clash. If one ordinary reading makes both true, leave it out.
- People in stories lie, misremember and hide things. Unreliable witnesses and mystery clues are not mistakes unless the narration or the detectives treat them as settled fact.
- At most 8 flags per chapter, strongest first. None is a fine answer.
- "typos": misspellings, missing or doubled words, wrong name, tense slips inside a sentence. At most 12 per chapter. Skip dialect in dialogue.
${notes ? `\nWhat the author wants you to know (may reveal the ending; never report it as a mistake):\n${notes}\n` : ''}${settled.length ? `\nThe author already said these are on purpose. Do not raise them again:\n${settled.map((s) => `- ${s.title}: ${s.why}`).join('\n')}\n` : ''}
# Character sheets
${sheets.map(sheetText).join('\n') || '(none yet)'}

# Notes from the rest of the book
${ledger.join('\n') || '(none)'}

# Chapters to check
${text}`;
}

function verifyPrompt(flags, byId, order, notes) {
  const around = (x) => {
    const c = byId[x.ch],
      n = order.indexOf(x.ch) + 1;
    return c.paras
      .slice(Math.max(0, x.p - 3), x.p + 2)
      .map((t, i) => `[${n}.${Math.max(0, x.p - 3) + i + 1}] ${t}`)
      .join('\n');
  };
  return `A first pass flagged possible continuity mistakes in a novel. Check each one against the real text and be strict: a false alarm wastes the author's time. Keep one only if the two passages truly clash, or a line is truly repeated by accident.
${notes ? `\nWhat the author wants you to know:\n${notes}\n` : ''}
Return only JSON: {"results":[{"n":1,"keep":true,"why":"one or two plain sentences naming both chapters","bq":"exact words copied from the second passage"}]}

${flags.map((f, i) => `### ${i + 1}. ${f.title}\nClaim: ${f.why}\nFirst passage:\n${around(f.a)}\nSecond passage:\n${around(f.b)}`).join('\n\n')}`;
}

// "7.12" -> {ch, p}, or null when no such paragraph exists.
function locate(tag, byId, order) {
  const m = String(tag || '').match(/(\d+)\.(\d+)/);
  if (!m) return null;
  const ch = order[+m[1] - 1],
    p = +m[2];
  return ch && byId[ch] && byId[ch].paras[p - 1] ? { ch, p } : null;
}
// A quote only counts if those words are in that paragraph.
const quoted = (q, para) => (q && plain(para).includes(plain(String(q))) ? String(q).trim() : '');

const str = (x, n) => String(x ?? '').slice(0, n);

async function read(model, list, order, notes, opts) {
  const r = await model.ask(readPrompt(list, order, notes), opts);
  return list
    .map((c) => {
      const n = order.indexOf(c.id) + 1,
        got = (r.chapters || []).find((x) => +x.n === n);
      if (!got) return null;
      const fix = (fs) =>
        (Array.isArray(fs) ? fs : [])
          .map((f) => {
            const m = String(f.at).match(/(\d+)\s*$/);
            return { t: str(f.t, 240), p: m ? +m[1] : 0 };
          })
          .filter((f) => f.t && c.paras[f.p - 1]);
      return {
        id: c.id,
        hash: c.hash,
        facts: fix(got.facts),
        people: (got.people || [])
          .map((p) => ({
            name: str(p.name, 80),
            also: (p.also || []).map((a) => str(a, 60)),
            facts: fix(p.facts),
          }))
          .filter((p) => p.name),
      };
    })
    .filter(Boolean);
}

async function makeSheets(model, readings, order, opts) {
  const r = await model.ask(sheetsPrompt(readings, order), opts);
  return (r.people || [])
    .filter((p) => p.name)
    .map((p) =>
      Object.fromEntries(
        ['name', 'role', 'looks', 'traits', 'likes', 'hates', 'strengths', 'weaknesses'].map(
          (k) => [k, str(p[k], 700)],
        ),
      ),
    );
}

const KINDS = ['facts', 'timeline', 'knows', 'character', 'leftover'];
async function check(model, list, all, readings, sheets, notes, settled, opts) {
  const order = all.map((c) => c.id),
    byId = Object.fromEntries(all.map((c) => [c.id, c])),
    here = new Set(list.map((c) => c.id));
  const r = await model.ask(checkPrompt(list, readings, sheets, order, notes, settled), opts);
  const dropped = { nowhere: 0, refuted: 0 };
  let flags = (r.flags || [])
    .map((f) => {
      const a = locate(f.a, byId, order),
        b = locate(f.b, byId, order);
      if (!a || !b || !here.has(a.ch) || (a.ch === b.ch && a.p === b.p)) {
        dropped.nowhere++;
        return null;
      }
      return {
        kind: KINDS.includes(f.kind) ? f.kind : 'facts',
        title: str(f.title, 120),
        why: str(f.why, 500),
        a: { ...a, q: quoted(f.aq, byId[a.ch].paras[a.p - 1]) },
        b: { ...b, q: '' },
      };
    })
    .filter(Boolean);
  // Possible leftovers found by plain code go through the same second look.
  for (const c of list)
    for (const f of findRepeats(c))
      if (
        !flags.some(
          (x) =>
            x.a.ch === c.id &&
            x.b.ch === c.id &&
            Math.abs(x.a.p - f.a.p) < 6 &&
            Math.abs(x.b.p - f.b.p) < 6,
        )
      )
        flags.push(f);
  if (flags.length) {
    const v = await model.ask(verifyPrompt(flags, byId, order, notes), opts);
    const res = new Map((v.results || []).map((x) => [+x.n, x]));
    flags = flags.filter((f, i) => {
      const x = res.get(i + 1);
      if (!x || x.keep !== true) {
        dropped.refuted++;
        return false;
      }
      if (x.why) f.why = str(x.why, 500);
      f.b.q = quoted(x.bq, byId[f.b.ch].paras[f.b.p - 1]) || f.b.q;
      return true;
    });
  }
  // Keep the wording with the flag, so it still reads right after the chapter is edited.
  for (const f of flags) {
    for (const s of [f.a, f.b]) s.text = byId[s.ch].paras[s.p - 1];
    f.id = hash(f.kind + f.a.ch + f.a.text + f.b.ch + f.b.text);
  }
  const typos = (r.typos || [])
    .map((t) => {
      const a = locate(t.at, byId, order);
      if (!a || !here.has(a.ch)) return null;
      const q = quoted(t.q, byId[a.ch].paras[a.p - 1]);
      return q ? { ...a, q: str(q, 200), note: str(t.note, 200), id: hash('t' + a.ch + q) } : null;
    })
    .filter(Boolean);
  return { flags, typos, dropped };
}

export {
  splitBook,
  findRepeats,
  batches,
  read,
  makeSheets,
  check,
  readPrompt,
  checkPrompt,
  plain,
  hash,
};
