// Saved work: small named JSON documents, private to the signed-in person.
export function openStore() {
  const queue = {}; // one write at a time per document
  const run = (k, fn) => (queue[k] = (queue[k] || Promise.resolve()).catch(() => {}).then(fn));
  const send = async (k, options) => {
    const r = await fetch('/api/library/' + encodeURIComponent(k), options);
    if (!r.ok) throw new Error('save ' + r.status);
  };
  return {
    async all() {
      const r = await fetch('/api/library');
      if (!r.ok) throw new Error('load ' + r.status);
      return r.json();
    },
    set(k, v) {
      const body = JSON.stringify(v);
      return run(k, () =>
        send(k, { method: 'PUT', headers: { 'content-type': 'application/json' }, body }),
      );
    },
  };
}
