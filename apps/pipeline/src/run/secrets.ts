import type { Env } from '../env.js';

export function knownSecrets(env: Env, credentialsOnly = false): string[] {
  const values = credentialsOnly ? [env.AI_GATEWAY_TOKEN, env.ANTHROPIC_API_KEY, env.X_BEARER, env.GITHUB_TOKEN, env.HF_TOKEN, env.ADMIN_ALERT_WEBHOOK, env.HEARTBEAT_URL] : Object.values(env);
  return values.filter((value): value is string => typeof value === 'string');
}
