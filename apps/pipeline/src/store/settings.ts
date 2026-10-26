import { configFromSettings } from '../domain/config.js';
import type { Config } from '../domain/types.js';

export async function loadConfig(db: D1Database): Promise<Config> {
  const settings = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  return configFromSettings(settings.results);
}
