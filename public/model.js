// The page's side of asking the model. The server picks which AI answers (server/providers).
// Resolves to parsed JSON, or rejects with {code}.
export const serverModel = {
  async ask(prompt, { signal } = {}) {
    let r;
    try {
      r = await fetch('/api/ask', {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      if (r.status === 401) throw { code: 'signed_out' };
      const out = await r.json();
      if (out.error) throw { code: out.error };
      return out.value;
    } catch (e) {
      if (signal?.aborted) throw { code: 'cancelled' };
      throw e?.code && typeof e.code === 'string' ? e : { code: 'upstream_error' };
    }
  },
};
