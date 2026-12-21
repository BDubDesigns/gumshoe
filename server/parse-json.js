/** Reads the JSON value out of a model's reply, allowing a code fence or a sentence around it. */
export function parseReply(text) {
  const tries = [text, text.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1]];
  const from = text.search(/[{[]/);
  const to = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (from >= 0 && to > from) tries.push(text.slice(from, to + 1));
  for (const t of tries) {
    if (!t) continue;
    try {
      return JSON.parse(t);
    } catch {
      // try the next shape
    }
  }
  throw { code: 'invalid_json' };
}
