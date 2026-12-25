# Implementation Plan: Pipeline core

**Branch**: `001-pipeline-core` | **Date**: 2026-10-25 | **Spec**: [spec.md](spec.md)
**Input**: Feature specification from `specs/001-pipeline-core/spec.md`

## Summary

Every 3 hours, one cron run of the `pipeline` Worker does all of the following:
1. Fetches Items from the six v1 Source kinds through official APIs.
2. Stores them in D1 and embeds new Items with bge-m3.
3. Hands everything to a pure, deterministic `storyEngine`, which matches Items to Stories (identity first, then similarity within 72h checked against the Story's anchor Item), runs the Relevance check, applies the Bump and 7-day lifetime rules, computes the bounded additive Hot score and decides which Stories become Published.
4. Summarizes Published Stories with Haiku, under a self-enforced $3 ledger that falls back to Gemma and then links-only.
5. Alerts the Admin on Source failure streaks, on cap hits, and, through an hourly watchdog cron, when the pipeline stalls.

Design decisions come from [research.md](research.md), two debates (`.claude/debate-logs/hot-score.md`, `clustering-store.md`) and the new [ADR-0007](../../docs/adr/0007-embeddings-in-d1-exact-cosine.md).

## Technical Context

**Language/Version**: TypeScript 5.x (strict), ES2022 modules, on the Workers runtime (`nodejs_compat` off unless a dependency needs it)
**Primary Dependencies**: `wrangler` 4.x; `@cloudflare/workers-types`; `fast-xml-parser` (RSS and Atom); `ulid`. No SDK for Anthropic or X: both are plain `fetch` through `Http`.
**Storage**: D1 (one database, `lexer`). Migrations live in `apps/pipeline/migrations/`. Schema in [data-model.md](data-model.md).
**Testing**:
- Vitest. Pure domain modules run under plain Node Vitest (`apps/pipeline/test/domain`).
- Adapters and orchestrator run under `@cloudflare/vitest-pool-workers` with local D1 and recorded fixtures.
- No live network or model calls in CI.
**Target Platform**: Cloudflare Workers Paid. Cron `0 */3 * * *` (run) and `17 * * * *` (watchdog). Bindings: D1, Workers AI, and secrets for AI Gateway, X, GitHub, HF and the Admin webhook.
**Project Type**: background worker (scheduled pipeline) in a monorepo with a shared types package.
**Performance Goals**:
- A run finishes in under 5 min wall time (15 min limit).
- Engine step under 10 s CPU for 300 arrivals against 7,200 candidate vectors.
- Under 200 D1 queries for the 300-Item fixture run. A production run needs more, because Items and observations load in pages and each X account reserves its cost; stay well under the 1,000 limit.
**Constraints**:
- 128 MB memory. 6 concurrent outbound connections.
- Haiku ≤ $3/month and X ≤ $5/month, each enforced by our own ledger.
- Workers AI within the free 10k Neurons/day (~1.2k expected), enforced by a daily ledger guard (FR-031a).
- Honest User-Agent and published rate limits (research-sources §2).
**Scale/Scope**:
- ~300 new Items/run, about 2,400/day.
- ~7,200 vectors in the 72h window.
- 10–25 Published Stories/day.
- 20 Watchlist accounts, ~10–20 RSS feeds.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design (below).*

| # | Principle | Status | Evidence |
|---|---|---|---|
| I | Shared Language & Recorded Decisions | ✅ Pass | Glossary terms used throughout. Star snapshot and Relevance check were added to `GLOSSARY.md` before planning. ADR-0007 records the embedding store decision. No Avoid words in identifiers (`Story`, `Item`, `Source`, `hotScore`, `bump`). |
| II | Test-First Domain Logic | ✅ Pass | Pure modules with no bindings, network or LLM, each test-first: Hot score (`hotScore`), Item-to-Story matching (`matching`), Bump and lifetime (`lifetime`), Publish threshold (`publication`), budget-cap fallback (`budget`), plus `relevance`, `health` and `storyEngine` (see [contracts/modules.md](contracts/modules.md)). Mocks only at ports. Digest selection and Cadence scheduling are Features 3–4. |
| III | End-to-End Coverage of Reader Flows | ✅ N/A | No reader-facing flow in this feature. CI stays model-free through recorded fixtures and fake ports. |
| IV | Guarded Changes | ✅ Pass | Every task goes through `test-guard`, `clean-code-guard` and the type check. Delegated tasks are reviewed. The `[risky]` lane covers Hot score, matching and budget. |
| V | Budget Is a Hard Limit | ✅ Pass | Own D1 ledger for Haiku ($3) and X ($5), checked before each call. Gateway and X console limits are backstops. Degrades Haiku → Gemma → links-only, and skips X for the month. No new paid service: Workers AI stays inside the free tier through the daily guard (fallback summaries stop at 80%, embeddings at 95%) and Vectorize isn't used. |
| VI | Permitted Sources Only | ✅ Pass | HN, HF, RSS, the official X API and the GitHub Search/REST API only (ADR-0003/5/6). No HTML scraping. `User-Agent: LexerBot/1.0 (+https://lexer.news/about)`. Per-host rate limits. Summarizer input limited to titles, excerpts (≤ 1,000 chars), README and model-card heads, and top comments. HF's trending sort isn't in HF's OpenAPI spec but is its public Hub API; a contract test pins it. |
| VII | Minimal Reader Data | ✅ N/A | No reader data in this feature. Nothing about readers goes to an LLM. |
| VIII | Simplicity on Cloudflare | ✅ Pass | One deployable (`pipeline`); `web` comes in Feature 2. No Queues, Vectorize or Durable Objects. D1 lease lock. Plain `fetch` instead of SDKs. Shared types package as the constitution specifies. |

**Gate result**: pass. No violations, so Complexity Tracking is empty.

## Project Structure

### Documentation (this feature)

```text
specs/001-pipeline-core/
├── spec.md
├── plan.md               # this file
├── research.md           # Phase 0 decisions
├── research-sources.md   # cited platform and API facts
├── data-model.md         # D1 schema and state transitions
├── quickstart.md         # run, test, calibrate locally
├── contracts/
│   ├── modules.md        # module interfaces (pure modules + ports)
│   ├── summary.schema.json
│   └── alerts.md
├── checklists/requirements.md
└── tasks.md              # /speckit-tasks (not yet)
```

### Source Code (repository root)

```text
package.json              # npm workspaces: apps/*, packages/*
tsconfig.base.json
apps/
└── pipeline/
    ├── wrangler.jsonc    # crons, D1, AI binding, vars
    ├── migrations/
    │   └── 0001_init.sql
    ├── src/
    │   ├── index.ts              # scheduled(): run or watchdog by cron string
    │   ├── run/
    │   │   ├── runPipeline.ts    # orchestrator: lease, stages, resume
    │   │   ├── config.ts         # re-exports Config construction from domain/config.ts
    │   │   ├── stages/           # fetch, embed, match, score, maintain, summarize, alert
    │   │   ├── summaryInput.ts   # builds SummaryInput (FR-024)
    │   │   └── watchdog.ts       # hourly stalled-pipeline check
    │   ├── domain/               # pure, no imports from run/ store/ sources/ ports/
    │   │   ├── storyEngine.ts
    │   │   ├── matching.ts
    │   │   ├── relevance.ts
    │   │   ├── hotScore.ts
    │   │   ├── lifetime.ts
    │   │   ├── publication.ts
    │   │   ├── budget.ts
    │   │   ├── health.ts
    │   │   ├── canonicalUrl.ts
    │   │   ├── summary.ts        # validateSummary, linksOnly
    │   │   ├── summaryPrompt.ts  # buildPrompt, shared by Haiku and Gemma
    │   │   ├── redact.ts         # redactSecrets
    │   │   └── types.ts
    │   ├── sources/
    │   │   ├── http.ts           # User-Agent, per-host limits, timeouts
    │   │   ├── hn.ts  hfModels.ts  hfPapers.ts  rss.ts  x.ts  github.ts
    │   ├── ports/
    │   │   ├── embedder.ts       # Workers AI bge-m3
    │   │   ├── summarizer.ts     # Haiku via AI Gateway, Gemma via Workers AI
    │   │   └── alerter.ts        # Discord webhook
    │   └── store/                # D1 queries, batched
    │       ├── db.ts  items.ts  stories.ts  runs.ts  spend.ts  alerts.ts  settings.ts  sourcesState.ts
    ├── scripts/                  # seed.ts, record.ts, clear-item.ts
    ├── seed/                     # sources, watchlist, settings, relevance_references (JSON)
    └── test/
        ├── domain/               # Node Vitest, pure
        ├── bench/                # vitest bench, not in CI
        ├── sources/              # recorded fixtures per Source (+ contract tests)
        ├── run/                  # vitest-pool-workers, local D1, fake ports
        └── fixtures/
packages/
└── shared/
    └── src/types.ts              # Story, Topic, SummaryMode for web (Feature 2)
tools/
└── calibrate/                    # offline replay and threshold calibration (dev only)
```

**Structure Decision**:
- **Workspaces:** npm workspaces, with `apps/pipeline` as the only deployable now; `apps/web` is added in Feature 2. `packages/shared` holds types that Feature 2 reads.
- **Pure domain:** `src/domain/` must not import from the other folders. A lint rule (`no-restricted-imports`) enforces this, which makes Constitution II structural.
- **Calibration tool:** `tools/calibrate` is a Node script, not a deployable.

## Phase notes

- **Stages in `runPipeline`**:
  1. Acquire the lease.
  2. Load `Config`.
  3. Fetch all Sources concurrently. Each Source catches its own errors.
  4. Persist Items, observations and star snapshots.
  5. Embed new Items in batches of 50.
  6. Load the engine input: active Stories, the 72h vectors, baseline samples and references.
  7. Run `storyEngine.advance`.
  8. Persist its decisions.
  9. Summarize up to 40 Stories through the budget-chosen summarizer, with a six-minute wall-clock budget to keep the run within its 15-minute limit. Deferred Stories are summarized in the next run (FR-037, SC-005).
  10. Update Source health and send alerts.
  11. Mark the run completed and release the lease.
- **Commits and resume**: each stage after fetching commits with `db.batch()` and records `runs.stage`.
- **Calibration before launch**:
  1. Deploy with `publish.bar` set very high (nothing Publishes).
  2. Let 3–5 days of runs record real data.
  3. Run `tools/calibrate` against the labelled set.
  4. Set the thresholds and lower the bar.

  This is a launch task, not a code dependency.
- **Benchmark**: a task measures CPU and memory of `storyEngine.advance` on 300 × 7,200 synthetic vectors. If CPU is over 10 s, switch to cosine over int8-quantized vectors, the next simplest option, before Vectorize (ADR-0007).

## Constitution Check (post-design)

Re-checked against data-model.md and contracts. All principles still pass:
- The design adds no deployable, no paid service and no new vocabulary beyond the glossary.
- `relevance_references` and `settings` are configuration, not new domain terms.
- `Bump timeline` is the glossary's own phrase.

## Complexity Tracking

No violations.
