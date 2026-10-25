import settings from '../../../seed/settings.json';
import { configFromSettings } from '../../../src/run/config.js';

/** The Config the seed script installs: the starting values every domain test reasons about. */
export const seededConfig = configFromSettings(
  Object.entries(settings).map(([key, value]) => ({ key, value: JSON.stringify(value) })),
);
