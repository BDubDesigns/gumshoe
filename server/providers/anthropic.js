import Anthropic from '@anthropic-ai/sdk';

export function anthropic(env) {
  if (!env.ANTHROPIC_API_KEY) throw new Error('Set ANTHROPIC_API_KEY.');
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const model = env.MODEL || 'claude-sonnet-5-6';

  return {
    async ask(prompt, { signal, onUsage } = {}) {
      let message;
      try {
        // Streamed so a long answer doesn't hit a connection timeout.
        const messages = [{ role: 'user', content: prompt }];
        message = await client.messages
          .stream({ model, max_tokens: 40000, messages }, { signal })
          .finalMessage();
      } catch (e) {
        if (signal?.aborted) throw { code: 'cancelled' };
        console.error('anthropic:', e.status ?? '', e.name);
        if (e.status === 429 || e.status === 529) throw { code: 'rate_limited' };
        if ([401, 403, 404].includes(e.status)) throw { code: 'not_configured' };
        throw { code: 'upstream_error' };
      }
      const u = message.usage;
      console.log(`ask ${model}: ${u.input_tokens} in, ${u.output_tokens} out`);
      onUsage?.({ model, in: u.input_tokens, out: u.output_tokens });
      if (message.stop_reason === 'refusal') throw { code: 'refused' };
      if (message.stop_reason === 'max_tokens') throw { code: 'invalid_json' };
      return message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    },
  };
}
