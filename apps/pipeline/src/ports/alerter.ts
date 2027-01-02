import type { HealthAlert } from '../domain/health.js';
import type { Alert } from '../domain/types.js';

export type AlertMessage =
  | Exclude<HealthAlert, { kind: 'pipeline_recovered' }>
  | (Extract<HealthAlert, { kind: 'pipeline_recovered' }> & { readonly runId: string })
  | (Alert & { readonly kind: 'repo_unsafe'; readonly headline: string })
  | { readonly kind: 'cap_reached'; readonly subject: string; readonly openedAt: number; readonly service: 'haiku' | 'x'; readonly cap: number; readonly period: string };

export interface Alerter { send(alerts: readonly AlertMessage[]): Promise<void> }

function format(alert: AlertMessage): string {
  switch (alert.kind) {
    case 'repo_unsafe': return `⚠️ Safety check failed: ${alert.headline} was hidden. You can unhide it on the admin page.`;
    case 'source_failing': return `⚠️ Source failing: ${alert.sourceName} has failed 3 runs in a row. Last error: ${alert.lastError.slice(0, 300)}. Last success: ${alert.lastSuccessAt === undefined ? 'never' : new Date(alert.lastSuccessAt).toISOString()}.`;
    case 'source_recovered': return `✅ Source recovered: ${alert.sourceName} succeeded after ${alert.failedRuns} failed runs.`;
    case 'pipeline_stalled': return `⚠️ Pipeline stalled: no run has completed since ${alert.stalledSince === undefined ? 'never' : `${new Date(alert.stalledSince).toISOString()} (${Math.floor(alert.hours ?? (alert.openedAt - alert.stalledSince) / 3_600_000)}h)`}.`;
    case 'pipeline_recovered': return `✅ Pipeline recovered: run ${alert.runId} completed.`;
    case 'cap_reached': return `💸 Budget cap reached: ${alert.service === 'haiku' ? 'Haiku' : 'X reads'} hit $${alert.cap} for ${alert.period}. ${alert.service === 'haiku' ? 'Summaries use the fallback model. Until next month, only Pinned Stories can be Published' : 'X skipped until next month'}.`;
    case 'relevance_unavailable': return '⚠️ Relevance check down: Haiku gave no answer in 3 runs in a row. New Stories are held.';
    case 'relevance_recovered': return '✅ Relevance check recovered: Haiku is answering again.';
    case 'run_failed': return `⚠️ Run failed: run ${alert.runId} failed at ${alert.stage}. Error: ${alert.error.slice(0, 300)}.`;
    case 'paid_source_empty': return `⚠️ Paid Source empty: ${alert.sourceName} spent $${alert.spentUsd.toFixed(3)} in run ${alert.runId} and stored 0 new Items.`;
  }
}

function messages(alerts: readonly AlertMessage[]): string[] {
  const chunks: string[] = [];
  let content = '';
  for (const alert of alerts) {
    let line = format(alert).replace(/[\r\n]+/g, ' ');
    if (content && content.length + 1 + line.length > 2000 && line.length <= 2000) {
      chunks.push(content);
      content = '';
    }
    line = (content ? '\n' : '') + line;
    while (content.length + line.length > 2000) {
      const room = 2000 - content.length;
      chunks.push(content + line.slice(0, room));
      line = line.slice(room);
      content = '';
    }
    content += line;
  }
  if (content) chunks.push(content);
  return chunks;
}

export class DiscordAlerter implements Alerter {
  constructor(private readonly webhook: string | undefined, private readonly fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init)) {}

  async send(alerts: readonly AlertMessage[]): Promise<void> {
    if (alerts.length === 0) return;
    if (!this.webhook) throw new Error('ADMIN_ALERT_WEBHOOK is missing');
    for (const content of messages(alerts)) {
      const response = await this.fetchImpl(this.webhook, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      });
      if (!response.ok) throw new Error(`Discord HTTP ${response.status}`);
    }
  }
}
