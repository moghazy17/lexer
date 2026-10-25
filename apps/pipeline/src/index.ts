import { RUN_CRON, WATCHDOG_CRON, type Env } from './env.js';
import { runPipeline } from './run/runPipeline.js';
import { watchdog } from './run/watchdog.js';

// workerd treats every named export of the main module as an entrypoint, so export only the handler.
export default {
  async scheduled(event, env, ctx) {
    if (event.cron === WATCHDOG_CRON) {
      ctx.waitUntil(watchdog(env));
      return;
    }
    if (event.cron === RUN_CRON) {
      ctx.waitUntil(runPipeline(event, env));
      return;
    }
    throw new Error(`unknown cron: ${event.cron}`);
  },
} satisfies ExportedHandler<Env>;
