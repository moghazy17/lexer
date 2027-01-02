import { readFile } from 'node:fs/promises';

const WRANGLER_CONFIG = new URL('../../../apps/pipeline/wrangler.jsonc', import.meta.url);

export async function readWranglerConfig(): Promise<{ account_id?: unknown; vars?: Record<string, unknown> }> {
  // Strip only whole-line comments so URLs in config values stay intact.
  return JSON.parse((await readFile(WRANGLER_CONFIG, 'utf8')).replace(/^\s*\/\/.*$/gm, ''));
}
