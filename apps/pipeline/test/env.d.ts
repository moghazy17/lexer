import type { D1Migration } from 'cloudflare:test';
import type { Env as PipelineEnv } from '../src/env';

declare global {
  namespace Cloudflare {
    interface Env extends PipelineEnv {
      MIGRATION_DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
