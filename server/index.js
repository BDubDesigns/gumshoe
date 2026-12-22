import { createHash } from 'node:crypto';
import { createApp } from './app.js';
import { pickProvider } from './providers/index.js';

const env = process.env;
try {
  const app = createApp({
    provider: pickProvider(env),
    codes: env.ACCESS_CODES,
    // Derived, so there's no extra setting: a new API key or access code signs everyone out.
    secret: createHash('sha256').update(`${env.ACCESS_CODES}|${env.ANTHROPIC_API_KEY}`).digest(),
    dataDir: env.DATA_DIR || './data',
    reportKey: env.REPORT_KEY,
    reportBook: env.REPORT_BOOK,
    dailyCalls: Number(env.DAILY_CALLS) || 150,
  });
  app.listen(Number(env.PORT) || 3000, () => console.log('Gumshoe is running'));
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
