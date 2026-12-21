// The page's side of a check. The run itself happens on the server (server/jobs.js), so it
// doesn't depend on this page staying open. Each call resolves to the run's status or null.
async function call(path, body) {
  const r = await fetch(path, {
    signal: AbortSignal.timeout(15000), // a phone waking up can leave a dead connection behind
    ...(body && {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (r.status === 401) throw { code: 'signed_out' };
  if (!r.ok) throw { code: 'unreachable' };
  return r.json();
}
export const checker = {
  status: () => call('/api/check'),
  start: (chapters) => call('/api/check', { chapters }),
  stop: () => call('/api/check/stop', {}),
};
