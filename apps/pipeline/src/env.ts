export interface Env {
  DB: D1Database;
  AI: Ai;
  AI_GATEWAY_ACCOUNT: string;
  AI_GATEWAY_ID: string;
  AI_GATEWAY_TOKEN?: string;
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_VIA_GATEWAY?: string;
  X_BEARER?: string;
  GITHUB_TOKEN?: string;
  HF_TOKEN?: string;
  ADMIN_ALERT_WEBHOOK?: string;
  HEARTBEAT_URL?: string;
}

export const RUN_CRON = '0 */3 * * *';
export const WATCHDOG_CRON = '17 * * * *';
export const RUN_REQUEST_CRON = '* * * * *';
