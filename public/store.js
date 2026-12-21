// Saved work: small named JSON documents, private to the signed-in person.
export function openStore() {
  const queue = {}; // one write at a time per document
  const unsaved = new Map(); // key -> newest body that hasn't reached the server
  const send = (k, body) => {
    unsaved.set(k, body);
    return (queue[k] = (queue[k] || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const r = await fetch('/api/library/' + encodeURIComponent(k), {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body,
        });
        // 409: a newer check replaced this. The page is about to load that one instead.
        if (!r.ok && r.status !== 409) throw new Error('save ' + r.status);
        if (unsaved.get(k) === body) unsaved.delete(k);
      }));
  };
  return {
    async all() {
      const r = await fetch('/api/library');
      if (!r.ok) throw new Error('load ' + r.status);
      return r.json();
    },
    set: (k, v) => send(k, JSON.stringify(v)),
    /** Waits for every save, and tries failed ones again. Rejects if any still fails. */
    async flush() {
      await Promise.allSettled(Object.values(queue));
      await Promise.all([...unsaved].map(([k, body]) => send(k, body)));
    },
  };
}
