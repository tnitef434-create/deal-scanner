import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
if (existsSync(ROOT + '.env')) process.loadEnvFile(ROOT + '.env');

export const config = {
  port: Number(process.env.PORT || 4680),
  /** Public mode: open to the internet, with limits and without a shared search history. */
  isPublic: process.env.PUBLIC === '1',
  /** The site builder turns web search off, so it does not flood the free search engine. */
  search: process.env.SEARCH !== 'off',
  /** Milliseconds between two App Store pages. */
  applePace: Number(process.env.APPLE_PACE || 330),
  home: (process.env.HOME_COUNTRY || 'NL').toUpperCase(),
  braveKey: process.env.BRAVE_API_KEY || '',
  proxyTemplate: process.env.PROXY_TEMPLATE || '',
  dataDir: process.env.DATA_DIR || ROOT + 'data',
  userAgent: 'DealScanner/1.0 (self-hosted price comparison)',
};
