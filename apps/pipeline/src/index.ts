export interface Env {
  DB: D1Database;
  AI: Ai;
  AI_GATEWAY_ACCOUNT: string;
  AI_GATEWAY_ID: string;
  AI_GATEWAY_TOKEN?: string;
  ANTHROPIC_API_KEY?: string;
  X_BEARER?: string;
  GITHUB_TOKEN?: string;
  HF_TOKEN?: string;
  ADMIN_ALERT_WEBHOOK?: string;
}

export const RUN_CRON = '0 */3 * * *';
export const WATCHDOG_CRON = '17 * * * *';

export async function runPipeline(_event: ScheduledController, _env: Env): Promise<void> {
  throw new Error('not implemented');
}

export async function watchdog(_env: Env): Promise<void> {
  throw new Error('not implemented');
}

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
