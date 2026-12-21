import { anthropic } from './anthropic.js';

// Each provider is (env) => ({ ask(prompt, { signal, onUsage }) -> Promise<string> }), rejecting with {code}:
// rate_limited, not_configured, refused, invalid_json or upstream_error.
// It calls onUsage({ model, in, out }) with the tokens spent, even when the answer is no use.
// To add one, write the file, list it here and set PROVIDER.
const providers = { anthropic };

export function pickProvider(env) {
  const make = providers[env.PROVIDER || 'anthropic'];
  if (!make) throw new Error(`Unknown PROVIDER. Use one of: ${Object.keys(providers).join(', ')}`);
  return make(env);
}
