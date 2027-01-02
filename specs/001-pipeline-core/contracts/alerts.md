# Admin alerts contract

Destination: the private `#lexer-alerts` Discord webhook (`ADMIN_ALERT_WEBHOOK` secret). It is not a Channel. Readers never receive these [FR-036].

All alerts and notices raised in one run, or one watchdog check, are sent as **one** Discord message with plain `content` (no embeds), one line per alert [FR-035b]. If the message would go over Discord's 2,000-character limit, it is split into the fewest messages that fit. Every alert has a recovery or close message, except `cap_reached`, which closes silently at month rollover, and `run_failed` and `paid_source_empty`, which are stored resolved.

| kind | When | Message |
|---|---|---|
| `source_failing` | 3rd consecutive failed run of a Source [FR-035] | `⚠️ Source failing: {source name} has failed 3 runs in a row. Last error: {error, max 300 chars, secrets redacted}. Last success: {ISO time or "never"}.` |
| `source_recovered` | first success after an open `source_failing` | `✅ Source recovered: {source name} succeeded after {n} failed runs.` |
| `pipeline_stalled` | watchdog: no completed run for ≥ 9h, then every further 9h while stalled [FR-035a] | `⚠️ Pipeline stalled: no run has completed since {ISO time or "never"} ({hours}h).` |
| `pipeline_recovered` | first completed run after an open `pipeline_stalled` | `✅ Pipeline recovered: run {run id} completed.` |
| `cap_reached` | first refusal of a paid call in a month [FR-033] | `💸 Budget cap reached: {Haiku \| X reads} hit ${cap} for {YYYY-MM}. {Summaries use the fallback model. Until next month, only Pinned Stories can be Published \| X skipped until next month}.` |
| `relevance_unavailable` | 3 runs in a row asked Haiku for a Relevance check and got no answer [FR-018j] | `⚠️ Relevance check down: Haiku gave no answer in 3 runs in a row. New Stories are held.` |
| `relevance_recovered` | first answer after an open `relevance_unavailable` | `✅ Relevance check recovered: Haiku is answering again.` |
| `run_failed` | a run is marked failed, including lease expiry [FR-035c] | `⚠️ Run failed: run {run id} failed at {stage}. Error: {error, max 300 chars, secrets redacted}.` |
| `paid_source_empty` | a paid Source spent money in the run and stored 0 new Items [FR-035d] | `⚠️ Paid Source empty: {source name} spent ${amount} in run {run id} and stored 0 new Items.` |

Dedupe: `alerts` table, one open row per (`kind`, `subject`). `run_failed` (subject = run id) and `paid_source_empty` (subject = Source id) are stored resolved so the next failure or empty paid run can alert again. A stall repeat resolves the previous open `pipeline_stalled` row first. A failed send is retried on the next run or watchdog tick, and the row is only marked sent after Discord returns 2xx. This never fails the run.
