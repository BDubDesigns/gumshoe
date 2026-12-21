// Who is signed in. The server keeps a signed cookie; the page never sees it.
export async function whoAmI() {
  const r = await fetch('/api/me');
  if (r.status === 401) return null;
  if (!r.ok) throw new Error('me ' + r.status);
  return (await r.json()).name;
}

// Resolves to a message to show, or '' when it worked.
export async function signIn(code) {
  const r = await fetch('/api/signin', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  }).catch(() => null);
  if (!r) return "Couldn't reach the site. Check your connection and try again.";
  if (r.status === 429) return 'Too many tries. Wait 15 minutes and try again.';
  return r.ok ? '' : "That code didn't match. Check it and try again.";
}

export const signOut = () =>
  fetch('/api/signout', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
