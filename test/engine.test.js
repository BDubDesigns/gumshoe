import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitBook, findRepeats, check, read } from '../public/engine.js';

const BOOK = `Title page
Prologue
The lamp was brass and it stood by the door.
Chapter One
“Night Train”
Mara was thirty when she boarded.
“You look tired,” he said.
************
Chapter 2: The Dock
Mara, forty that spring, picked up the copper lamp.
The harbor master closed the heavy green ledger with a sigh.
Nobody spoke.
The harbor master closed his heavy green ledger with a sigh.`;

test('splits chapters and drops the title page and scene breaks', () => {
  const b = splitBook(BOOK);
  assert.deepEqual(
    b.map((c) => [c.name, c.title, c.paras.length]),
    [
      ['Prologue', '', 1],
      ['Chapter One', 'Night Train', 2],
      ['Chapter 2', 'The Dock', 4],
    ],
  );
});

test('finds a line pasted twice', () => {
  const [hit, ...rest] = findRepeats(splitBook(BOOK)[2]);
  assert.deepEqual([hit.a.p, hit.b.p, rest.length], [2, 4, 0]);
});

test('drops invented places, refuted flags and quotes that are not in the text', async () => {
  const all = splitBook(BOOK);
  const answers = [
    {
      flags: [
        { kind: 'facts', title: 'Age', why: 'x', a: '3.1', aq: 'forty that spring', b: '2.1' },
        { kind: 'facts', title: 'Invented', why: 'x', a: '3.99', b: '2.1' },
        { kind: 'facts', title: 'Weak', why: 'x', a: '3.3', b: '1.1' },
      ],
      typos: [{ at: '3.1', q: 'not in the book', note: '' }],
    },
    {
      results: [
        { n: 1, keep: true, why: 'Thirty, then forty.', bq: 'made up words' },
        { n: 2, keep: false },
        { n: 3, keep: false },
      ],
    },
  ];
  const model = { ask: async () => answers.shift() };
  const r = await check(model, [all[2]], all, [], [], '', [], {});
  assert.equal(r.flags.length, 1);
  assert.equal(r.flags[0].a.q, 'forty that spring');
  assert.equal(r.flags[0].b.q, '');
  assert.equal(r.flags[0].b.text, 'Mara was thirty when she boarded.');
  assert.equal(r.typos.length, 0);
});

test('keeps only facts tied to a real paragraph', async () => {
  const all = splitBook(BOOK);
  const facts = [
    { t: 'Mara is thirty', at: '2.1' },
    { t: 'nowhere', at: '2.50' },
  ];
  const model = { ask: async () => ({ chapters: [{ n: 2, people: [], facts }] }) };
  const ids = all.map((c) => c.id);
  const [r] = await read(model, [all[1]], ids, '', {});
  assert.deepEqual(r.facts, [{ t: 'Mara is thirty', p: 1 }]);
});
