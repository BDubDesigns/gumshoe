// The page: state, buttons and drawing. Checks run on the server; this follows along.
import * as Engine from './engine.js';
import { whoAmI, signIn, signOut } from './session.js';
import * as Book from './book.js';
import { checker } from './checker.js';
import { openStore } from './store.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null && k !== false));
  return n;
};
const btn = (text, onclick, cls = '') =>
  el('button', { textContent: text, onclick, className: cls });
const FIELDS = [
  ['role', 'Who they are'],
  ['looks', 'Looks'],
  ['traits', 'How they behave'],
  ['likes', 'Likes'],
  ['hates', 'Hates'],
  ['strengths', 'Strengths'],
  ['weaknesses', 'Weaknesses'],
];
const KIND = {
  facts: 'Facts clash',
  timeline: 'Timeline',
  knows: 'How do they know?',
  character: 'Out of character',
  leftover: 'Leftover text',
};
const SAY = {
  rate_limited:
    "Claude is busy right now. What's finished is saved. Wait a minute and press the button to carry on.",
  daily_limit:
    "That's today's limit for checking. What's finished is saved, and it picks up here tomorrow.",
  signed_out: "You've been signed out. Reload the page and sign in. What's finished is saved.",
  not_configured:
    "The checker isn't connected to Claude yet. Whoever runs this site needs to check its API key.",
  refused: "Claude declined to read this part. What's finished is saved.",
  invalid_json: "Claude's answer came back garbled. Press the button again to retry that part.",
};
const INTERRUPTED =
  "Something interrupted the check. What's finished is saved. Press the button to carry on.";
let store = null,
  job = null, // the run being followed, if any
  seen = '', // the last save from a run that this page has loaded
  edits = 0,
  view = 'chapters',
  filter = '';
// chapters: ordered; readings, results: by chapter id
const S = Book.openBook({});

const nameOf = (id) => S.chapters.find((c) => c.id === id)?.name || id;
const isRead = (c) => Book.isRead(S, c);
const isChecked = (c) => S.results[c.id]?.hash === c.hash;
const open = (r) => ({
  flags: (r?.flags || []).filter((f) => !f.done),
  typos: (r?.typos || []).filter((t) => !t.done),
});
const save = (k, v) => {
  edits++;
  return store.set(k, v).catch(saveFailed);
};
const saveBook = () =>
  save('book', {
    order: S.chapters.map((c) => c.id),
    notes: S.notes,
    settled: S.settled,
    sheets: S.sheets,
    cast: S.cast,
  });
const saveFailed = () => say("Couldn't save just now. Keep this page open and try again.");
function say(t) {
  $('msg').textContent = t || '';
  $('msg').hidden = !t;
  if (t) $('msg').scrollIntoView({ block: 'nearest' });
}

// ---------- getting chapters in ----------
const rank = (c) => {
  const w =
    'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(
      ' ',
    );
  if (/^prologue/i.test(c.name)) return -1;
  if (/^epilogue/i.test(c.name)) return 1e6;
  const m = c.name.toLowerCase().match(/^chapter (.+)$/);
  if (!m) return null;
  if (+m[1]) return +m[1];
  const p = m[1].split(/[- ]/),
    tens = { twenty: 20, thirty: 30, forty: 40, fifty: 50 };
  const n = tens[p[0]] ? tens[p[0]] + (w.indexOf(p[1]) + 1) : w.indexOf(p[0]) + 1;
  return n || null;
};
const key = (c) => {
  const r = rank(c);
  return r === null ? c.id : r === -1 ? 'prologue' : r === 1e6 ? 'epilogue' : 'chapter-' + r;
};

function addText(text, name) {
  const got = Engine.splitBook(text, name);
  let changed = 0,
    added = 0;
  for (const c of got) {
    c.id = key(c);
    if (got.some((o) => o !== c && o.id === c.id && got.indexOf(o) < got.indexOf(c)))
      c.id += '-' + Engine.hash(c.title + c.hash).slice(0, 4);
    const i = S.chapters.findIndex((x) => x.id === c.id);
    if (i < 0) {
      S.chapters.push(c);
      added++;
    } else {
      if (S.chapters[i].hash === c.hash) continue;
      S.chapters[i] = c;
      changed++;
    }
    save('ch-' + c.id, c);
  }
  if (S.chapters.every((c) => rank(c) !== null)) S.chapters.sort((a, b) => rank(a) - rank(b));
  saveBook();
  draw();
  if (!got.length) say('No text found in that file.');
  else say('');
  return { added, changed };
}
async function addFiles(files) {
  for (const f of files) {
    try {
      let text;
      if (/\.docx$/i.test(f.name)) {
        if (!window.mammoth) throw 0;
        text = (await mammoth.extractRawText({ arrayBuffer: await f.arrayBuffer() })).value;
      } else if (/\.txt$/i.test(f.name)) text = await f.text();
      else {
        say("That file type won't work here. Save it as a Word .docx and try again.");
        continue;
      }
      addText(text, f.name.replace(/\.\w+$/, ''));
    } catch {
      say(`Couldn't open ${f.name}. Save it as a .docx in Word and try again.`);
    }
  }
  $('file').value = '';
}

// ---------- running the checker ----------
const step = (text, n, of) => {
  $('barText').textContent = text;
  $('meter').firstElementChild.style.width = Math.round((100 * n) / Math.max(1, of)) + '%';
};
let line = Promise.resolve(), // starting and following take turns, so neither sees the other half done
  timer = 0;
const inLine = (fn) => (line = line.then(fn).catch(console.error));

// chapters: ids to check, or null to only write the character sheets
function run(chapters) {
  if (job || !S.chapters.length) return;
  job = { state: 'starting' };
  say('');
  $('bar').hidden = false;
  step('Starting…', 0, 1);
  draw();
  inLine(async () => {
    try {
      await store.flush(); // the server checks what's saved, so everything has to be there
    } catch {
      return finish("Couldn't save your book, so the check didn't start. Try again in a moment.");
    }
    try {
      job = await checker.start(chapters);
      draw();
      await follow(job);
    } catch (e) {
      finish(SAY[e?.code] || "Couldn't reach the site. Check your connection and try again.");
    }
  });
}
function finish(message) {
  job = null;
  $('bar').hidden = true;
  draw();
  if (message) say(message);
}
const update = () =>
  inLine(async () => {
    try {
      await follow(await checker.status());
    } catch (e) {
      if (e?.code === 'signed_out') return finish(SAY.signed_out);
      if (!job) return;
      $('barText').textContent = 'Reconnecting. The check is still going…';
      again();
    }
  });
const again = () => {
  clearTimeout(timer);
  timer = setTimeout(update, 2000);
};
async function follow(now) {
  const mark = now ? `${now.id} ${now.rev}` : seen;
  const changed = mark !== seen;
  const fresh = !changed || (await reload());
  if (fresh) seen = mark;
  if (job?.state === 'starting') return; // this status is from before the button was pressed
  if (now?.state === 'running') {
    const joined = !job;
    job = now;
    $('bar').hidden = false;
    step(now.text, now.n, now.of);
    if (joined || (changed && fresh)) draw(); // not every time: drawing closes whatever is open
    return again();
  }
  if (!fresh) return again();
  if (!job) return changed && draw();
  if (!now) return finish(INTERRUPTED); // the server restarted
  finish(now.state === 'failed' && (SAY[now.error] || INTERRUPTED));
  if (now.state === 'done' && now.chapters) {
    filter = now.chapters.length === 1 ? now.chapters[0] : '';
    show('flags');
  }
}
// Loads what the run saved. Resolves to false when it has to wait for the author's own changes.
const typing = () =>
  $('people').contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA';
async function reload() {
  if (typing()) return false;
  try {
    await store.flush();
    const before = edits,
      docs = await store.all();
    if (edits !== before || typing()) return false;
    Object.assign(S, Book.openBook(docs));
    return true;
  } catch {
    return false;
  }
}

// ---------- drawing ----------
function show(v) {
  view = v;
  draw();
  scrollTo(0, 0);
}
function draw() {
  for (const b of $('nav').children) {
    if (b.dataset.v === view) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  const total = S.chapters.reduce((n, c) => n + open(S.results[c.id]).flags.length, 0);
  $('nav').children[2].textContent = total ? `Flags (${total})` : 'Flags';
  for (const v of ['chapters', 'people', 'flags']) $(v).hidden = v !== view;
  ({ chapters: drawChapters, people: drawPeople, flags: drawFlags })[view]();
}
function drawChapters() {
  const has = S.chapters.length,
    left = S.chapters.filter((c) => !isChecked(c));
  $('drop').querySelector('h2').textContent = has ? 'Add or update chapters' : 'Drop in your book';
  $('drop').querySelector('p').textContent = has
    ? 'Drop in a newer copy any time. Only chapters that changed get read again.'
    : 'A Word file (.docx), whole book or one chapter. Chapters split on their own.';
  $('noteBox').hidden = !has;
  const words = S.chapters.reduce((n, c) => n + c.words, 0);
  $('steps').replaceChildren(
    ...(!has
      ? []
      : [
          el('h2', {
            textContent: `${has} ${has === 1 ? 'chapter' : 'chapters'}, ${words.toLocaleString()} words`,
          }),
          el(
            'div',
            { className: 'row' },
            Object.assign(
              btn(
                left.length === has
                  ? 'Check the whole book'
                  : left.length
                    ? `Check the ${left.length} left`
                    : 'Check it all again',
                () => run((left.length ? left : S.chapters).map((c) => c.id)),
                'go',
              ),
              { disabled: !!job },
            ),
            el('span', { className: 'soft', textContent: 'Or check one chapter below.' }),
          ),
        ]),
  );
  $('chapters').insertBefore($('drop'), has ? $('noteBox').nextSibling : $('chapters').firstChild);
  $('chList').replaceChildren(
    ...S.chapters.map((c) => {
      const o = open(S.results[c.id]),
        st = isChecked(c)
          ? (o.flags.length ? `${o.flags.length} to look at` : 'Nothing to look at') +
            (o.typos.length ? `, ${o.typos.length} typos` : '')
          : S.results[c.id]
            ? 'Changed since the last check'
            : isRead(c)
              ? 'Read, not checked yet'
              : 'Not checked yet';
      return el(
        'div',
        { className: 'ch' },
        el(
          'div',
          {},
          el('h3', { textContent: c.title ? `${c.name}: ${c.title}` : c.name }),
          el('p', { className: 'soft', textContent: st }),
        ),
        isChecked(c)
          ? btn('See', () => {
              filter = c.id;
              show('flags');
            })
          : Object.assign(
              btn('Check', () => run([c.id])),
              { disabled: !!job, ariaLabel: `Check ${c.name}` },
            ),
      );
    }),
  );
}
function drawPeople() {
  if (typing()) return;
  const list = S.sheets.filter((s) => !s.gone),
    unread = S.chapters.some((c) => !isRead(c));
  $('people').replaceChildren(
    el('h2', { textContent: list.length ? 'Fix anything it got wrong' : 'No characters yet' }),
    el('p', {
      className: 'soft',
      textContent: list.length
        ? 'The checker compares every chapter to these. Changes save when you leave the box.'
        : S.chapters.length
          ? 'The sheets are written from your chapters. You correct them, no forms to fill in.'
          : 'Add your book on the Chapters tab first.',
    }),
    el(
      'div',
      { className: 'row' },
      S.chapters.length && (unread || !list.length)
        ? Object.assign(
            btn('Write the character sheets', () => run(null), 'go'),
            { disabled: !!job },
          )
        : null,
      btn('Add a character', () => {
        S.sheets.push({ name: 'New character', edited: true });
        saveBook();
        draw();
        const d = [...document.querySelectorAll('.person')].at(-1);
        d.open = true;
        d.querySelector('textarea').focus();
      }),
    ),
    el(
      'div',
      {},
      ...list.map((s, i) => {
        const head = el('span', { className: 'soft', textContent: s.role || '' }),
          nm = document.createTextNode(s.name);
        const box = (k, label) =>
          el(
            'label',
            {},
            label,
            el('textarea', {
              id: `p${i}-${k}`,
              rows: 1,
              value: s[k] || '',
              onchange: (e) => {
                s[k] = e.target.value.trim();
                s.edited = true;
                nm.data = s.name || 'Unnamed';
                head.textContent = s.role || '';
                saveBook();
              },
            }),
          );
        return el(
          'details',
          { className: 'person' },
          el('summary', {}, nm, head),
          box('name', 'Name'),
          ...FIELDS.map(([k, l]) => box(k, l)),
          el(
            'p',
            { style: 'margin-top:12px' },
            btn('Remove', () => {
              s.gone = s.edited = true;
              saveBook();
              draw();
            }),
          ),
        );
      }),
    ),
  );
}
function passage(s) {
  const q = el('blockquote', {}, el('b', { textContent: nameOf(s.ch) })),
    t = s.text;
  // Find the quoted words again, ignoring curly or straight quote marks.
  const flat = (x) => x.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").toLowerCase(),
    i = s.q ? flat(t).indexOf(flat(s.q)) : -1;
  if (i < 0) q.append(t);
  else
    q.append(
      t.slice(0, i),
      el('mark', { textContent: t.slice(i, i + s.q.length) }),
      t.slice(i + s.q.length),
    );
  return q;
}
function drawFlags() {
  const done = S.chapters.filter((c) => S.results[c.id]),
    chs = done.filter((c) => !filter || c.id === filter);
  const keep = (c) => save('fl-' + c.id, S.results[c.id]);
  const flags = chs.flatMap((c) => open(S.results[c.id]).flags.map((f) => [c, f])),
    typos = chs.flatMap((c) => open(S.results[c.id]).typos.map((t) => [c, t]));
  const decided = chs.flatMap((c) =>
    S.results[c.id].flags.filter((f) => f.done).map((f) => [c, f]),
  );
  const pick = el(
    'select',
    {
      id: 'which',
      ariaLabel: 'Show flags for',
      onchange: (e) => {
        filter = e.target.value;
        draw();
      },
    },
    el('option', { value: '', textContent: 'Whole book' }),
    ...done.map((c) =>
      el('option', { value: c.id, textContent: c.name, selected: c.id === filter }),
    ),
  );
  $('flags').replaceChildren(
    el('h2', {
      textContent: !done.length
        ? 'No checks yet'
        : flags.length
          ? `${flags.length} ${flags.length === 1 ? 'thing' : 'things'} to look at`
          : 'Nothing left to look at',
    }),
    done.length
      ? pick
      : el('p', {
          className: 'soft',
          textContent:
            'Check a chapter and what it finds shows up here, with both passages side by side.',
        }),
    flags.length
      ? el('p', {
          className: 'soft',
          textContent:
            'You decide. "I meant that" tells the checker to leave it alone from now on.',
        })
      : '',
    el(
      'div',
      {},
      ...flags.map(([c, f]) =>
        el(
          'article',
          { className: 'flag' },
          el('span', { className: 'kind', textContent: KIND[f.kind] }),
          el('h3', { textContent: f.title }),
          el('p', { textContent: f.why }),
          el('div', { className: 'pair' }, passage(f.a), passage(f.b)),
          el(
            'div',
            { className: 'row' },
            btn(
              "I'll fix it",
              () => {
                f.done = 'fix';
                keep(c);
                draw();
              },
              'go',
            ),
            btn('I meant that', () => {
              f.done = 'meant';
              S.settled.push({ id: f.id, title: f.title, why: f.why });
              keep(c);
              saveBook();
              draw();
            }),
          ),
        ),
      ),
    ),
    typos.length
      ? el(
          'div',
          {},
          el('h2', {
            textContent: `${typos.length} possible ${typos.length === 1 ? 'typo' : 'typos'}`,
            style: 'margin:14px 0',
          }),
          ...typos.map(([c, t]) =>
            el(
              'div',
              { className: 'typo' },
              el('q', { textContent: t.q }),
              el('small', { textContent: `${c.name}. ${t.note}` }),
              btn('Done', () => {
                t.done = true;
                keep(c);
                draw();
              }),
            ),
          ),
        )
      : '',
    decided.length
      ? el(
          'details',
          {},
          el('summary', {
            textContent: `Decided (${decided.length})`,
            style: 'cursor:pointer;min-height:44px',
          }),
          ...decided.map(([c, f]) =>
            el(
              'div',
              { className: 'typo' },
              el('span', { textContent: f.title }),
              el('small', {
                textContent: `${c.name}. ${f.done === 'fix' ? "You'll fix it" : 'You meant that'}`,
              }),
              btn('Undo', () => {
                delete f.done;
                S.settled = S.settled.filter((s) => s.id !== f.id);
                keep(c);
                saveBook();
                draw();
              }),
            ),
          ),
        )
      : '',
  );
}

// ---------- buttons ----------
$('nav').onclick = (e) => {
  const v = e.target.dataset.v;
  if (v) {
    if (v === 'flags' && view !== 'flags') filter = '';
    show(v);
  }
};
$('pick').onclick = () => $('file').click();
$('file').onchange = (e) => addFiles([...e.target.files]);
for (const t of ['dragover', 'dragleave', 'drop'])
  $('drop').addEventListener(t, (e) => {
    e.preventDefault();
    $('drop').classList.toggle('over', t === 'dragover');
    if (t === 'drop') addFiles([...e.dataTransfer.files]);
  });
$('pasteBtn').onclick = () => {
  $('pasteBox').hidden = !$('pasteBox').hidden;
  if (!$('pasteBox').hidden) $('pasteName').focus();
};
$('pasteAdd').onclick = () => {
  const n = $('pasteName').value.trim() || 'Chapter ' + (S.chapters.length + 1),
    t = $('pasteText').value;
  if (!t.trim()) return say("Paste the chapter's text first.");
  addText(
    n +
      '\n' +
      t.replace(
        new RegExp('^\\s*' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\n', 'i'),
        '',
      ),
    n,
  );
  $('pasteName').value = $('pasteText').value = '';
  $('pasteBox').hidden = true;
};
$('notes').onchange = (e) => {
  S.notes = e.target.value.trim();
  saveBook();
};
$('stop').onclick = () => {
  $('barText').textContent = 'Stopping…';
  inLine(() => checker.stop().catch(() => {}));
  update();
};
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && store) update();
});
$('signin').onsubmit = async (e) => {
  e.preventDefault();
  $('signinMsg').textContent = '';
  const err = await signIn($('code').value.trim());
  if (err) {
    $('signinMsg').textContent = err;
    return;
  }
  $('code').value = '';
  start();
};
$('signout').onclick = async () => {
  await signOut();
  location.reload();
};

async function start() {
  const me = await whoAmI().catch(() => undefined);
  $('loading').hidden = true;
  if (me === undefined)
    return say("Couldn't reach the site. Check your connection and reload the page.");
  $('signin').hidden = !!me;
  $('nav').hidden = $('signout').hidden = !me;
  if (!me) return $('code').focus();
  store = openStore();
  try {
    // Status first: anything saved after it shows up as a new rev and gets loaded then.
    const now = await checker.status();
    Object.assign(S, Book.openBook(await store.all()));
    if (now) seen = `${now.id} ${now.rev}`;
    if (now?.state === 'failed') say(SAY[now.error] || INTERRUPTED);
    $('notes').value = S.notes;
  } catch {
    // Never start on top of a book that failed to load: a save would replace it.
    $('nav').hidden = true;
    return say("Couldn't open your saved book. Check your connection and reload the page.");
  }
  draw();
  update();
}
start();
