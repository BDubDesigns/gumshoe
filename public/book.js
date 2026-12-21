// What a saved book looks like. The page and the server's checker both read it through here.

/** Saved documents, by key, as one book. */
export function openBook(docs) {
  const book = docs.book || {};
  const ids = Object.keys(docs)
    .filter((k) => k.startsWith('ch-'))
    .map((k) => k.slice(3));
  const order = (book.order || []).filter((id) => ids.includes(id));
  const chapters = [...order, ...ids.filter((id) => !order.includes(id))].map(
    (id) => docs['ch-' + id],
  );
  const pick = (kind) =>
    Object.fromEntries(
      chapters.filter((c) => docs[kind + c.id]).map((c) => [c.id, docs[kind + c.id]]),
    );
  return {
    chapters,
    readings: pick('rd-'),
    results: pick('fl-'),
    sheets: book.sheets || [],
    settled: book.settled || [],
    notes: book.notes || '',
    cast: book.cast || '',
  };
}

export const isRead = (book, c) => book.readings[c.id]?.hash === c.hash;

/** New sheets from the checker, except that anything the author edited, added or removed stays. */
export function mergeSheets(fresh, current) {
  const same = (a) => (b) => a.name.toLowerCase() === b.name.toLowerCase();
  const kept = current.filter((s) => s.edited);
  return [
    ...fresh.map((f) => kept.find(same(f)) || f),
    ...kept.filter((k) => !fresh.some(same(k))),
  ];
}
