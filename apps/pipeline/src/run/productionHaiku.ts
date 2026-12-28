import type { HaikuOptions } from '../ports/haiku.js';
import type { RunContext } from './runPipeline.js';

export function productionHaikuOptions(ctx: RunContext): HaikuOptions | undefined {
  if (ctx.env.ANTHROPIC_VIA_GATEWAY !== '1' || !ctx.env.ANTHROPIC_API_KEY) return undefined;
  return { account: ctx.env.AI_GATEWAY_ACCOUNT, gatewayId: ctx.env.AI_GATEWAY_ID,
    apiKey: ctx.env.ANTHROPIC_API_KEY, gatewayToken: ctx.env.AI_GATEWAY_TOKEN,
    fetch: (input, init) => ctx.http.fetchOnce(input instanceof Request ? input.url : String(input), init) };
}
