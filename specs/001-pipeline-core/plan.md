# Implementation Plan: Pipeline core

**Branch**: `001-pipeline-core` | **Date**: 2026-10-25 | **Spec**: [spec.md](spec.md)
**Input**: Feature specification from `specs/001-pipeline-core/spec.md`

## Summary

The `pipeline` Worker runs every 3 hours and on eligible Admin requests. Each run does all of the following:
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
**Target Platform**: Cloudflare Workers Paid. Cron `0 */3 * * *` runs the pipeline, `17 * * * *` runs the watchdog, and `* * * * *` checks D1 for an Admin run request. Bindings: D1, Workers AI, and secrets for AI Gateway, X, GitHub, HF and the Admin webhook.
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
    │   ├── index.ts              # scheduled(): dispatch by cron string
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

# Amendment 2026-12-27: Haiku Relevance check

Covers FR-018a to FR-018j, FR-029 and SC-007a. Decision record: [ADR-0011](../../docs/adr/0011-haiku-for-the-relevance-check.md). Research: R14. Where this section disagrees with the text above, this section wins.

## Design

The `matched` stage stays free of network calls. Publishing of un-Pinned Stories moves from it to the `scored` stage, which today only copies a count.

1. **`matched`**: `advance` scores Stories and still Publishes Pinned ones. It no longer Publishes on the free check. It returns `candidates` instead: active, unpublished, un-Pinned, visible Stories at or above the check bar, highest Hot score first. They are saved in `runs.stats` in the same transaction, as `summaryNeeds` is. An Item that joins a Story marks its verdict stale in that transaction.
2. **`scored`**: for each candidate, a pure function decides *ask*, *pass*, *fail* or *hold* from the stored verdict. The stage asks Haiku for the first 40 that need it and stores each verdict as it arrives. One final transaction then Publishes the Stories that pass and are at the minimum bar, adds their `first` summary needs and records the stage.
3. **`summarized`** is unchanged and picks those Stories up in the same run.
4. **`alerted`** raises or closes the "Haiku gave no answer" Admin alert from the last 3 runs that asked anything. No new state is needed.

**Resume**: a stored verdict is not paid for twice, and Publishing happens once in the final transaction. A crash between Haiku's answer and its storage can cost one repeated call; the ledger keeps the reservation.

**Outcomes of one call**

| Haiku's reply | Stored | Decision |
|---|---|---|
| Score 0–100 | score, version, time | pass when score ≥ `relevance.pass_mark` |
| Refusal, cut off, or not the expected JSON | failure count + 1 | hold; the free check from the 2nd time, unless Haiku rejected the Story before |
| HTTP error, timeout, missing key | nothing | hold |
| Not sent: cap reached | nothing | the free check for every Story still waiting, unless Haiku rejected the Story before; one cap alert a month |
| Not sent: over 40, or out of time | nothing | hold |

**Time limit**: 4 calls at once, 20 seconds each, 2 minutes for the stage. Fetching (3 min), checks (2 min) and summaries (6 min) still fit in the 15-minute run.

**Version**: a hash of the prompt, model and request options. A wording change can't be shipped without re-asking.

**Shared Haiku code**: the request, cost reading and reserve-then-correct steps now live inside the summarizer. They move to one shared module used by both, so there is one paid path. Summary behaviour must not change.

**Existing `relevant` and `relevance_score` columns** keep the free check's result, so `tools/calibrate --check` stays valid. Its Published-per-day figure still uses the free check, so read it as an upper estimate.

## New and changed files

| File in `apps/pipeline` | Change |
|---|---|
| `migrations/0008_relevance_verdict.sql` | verdict columns, two alert kinds (the three settings go in `seed/settings.json`) |
| `src/domain/relevanceVerdict.ts` (new) | pure: ask, pass, fail or hold |
| `src/domain/relevancePrompt.ts` (new) | pure: prompt, input limits, version, answer validation |
| `src/ports/haiku.ts` (new), `src/ports/relevanceJudge.ts` (new) | shared Haiku request; the check's adapter |
| `src/run/haikuBudget.ts` (new) | reserve, call, correct; used by both stages |
| `src/store/relevance.ts` (new) | read candidates, save verdicts, final Publish transaction |
| `src/run/stages/score.ts` | runs the check and Publishes |
| `src/domain/storyEngine.ts`, `src/store/stories.ts` | `candidates`, stale mark |
| `src/domain/health.ts`, `src/run/stages/alert.ts`, `src/ports/alerter.ts` | the new alert and its recovery |
| `tools/calibrate/src/judge.ts` (new) | scores labelled Items with the production prompt (`npm run judge`) |

## Meeting SC-007a

1. **Tune** on the 316 seen labels, split once into two fixed halves. Compare the current wording with and without low-effort thinking, at most 4 rounds. Expected cost: about $0.02 a round without thinking and $0.05 with it, **at most $0.20 in total**. The first call also proves the AI Gateway path.
2. **Collect** real verdicts in production with `publish.bar` at 99 and the check bar at 1. If 100 Stories take longer than a week, lower the check bar.
3. **Prove** on 100 fresh Stories, at least 30 off-topic, that the Admin labels without seeing Haiku's score.

## Rollout

Each step needs the Admin's yes: merge, migration 0008, deploy, settings changes.

- The migration comes first. It only adds columns, and the running version ignores them. `npm run deploy` then inserts the missing settings. Rebuilding `alerts` follows migration 0005.
- `publish.bar` stays at 99, so a fault can't reach readers.
- To stop paying for checks, set `relevance.max_checks_per_run` to 0: Stories are then held. Rolling back the Worker needs no schema change.

## Constitution Check

| # | Status | Evidence |
|---|---|---|
| I | ✅ | "Relevance check" keeps its glossary meaning. ADR-0011 is accepted. |
| II | ✅ | The verdict, prompt and alert rules are pure modules, built test-first. |
| III | ✅ N/A | No reader flow. |
| IV | ✅ | Delegated diffs are reviewed; guards run before the PR. Haiku fixtures come from the live tuning calls. Done only after a production run is checked. |
| V | ✅ | Same $3 cap and ledger, no new service. The cap degrades to the free check. |
| VI | ✅ | Only titles, excerpts, links and Source names already stored. |
| VII | ✅ N/A | No reader data. |
| VIII | ✅ | No new deployable, stage or dependency. |

## Risks

- **Parallel work**: the branch `fix/pipeline-leftovers` may touch the same alert code. Merge `main` before the PR.
- **Stage order**: moving Publishing touches the most sensitive code. Existing engine and publish tests must be changed only where they assert Publishing by the free check.
- **Security Stories**: Haiku may refuse some. Tuning reports refusals separately.

---

# Amendment 2027-01-01: Finds first and Private summaries

Covers FR-018k to FR-018r, FR-022a to FR-022e, FR-025a to FR-025c, FR-039, SC-007b, SC-007c and SC-008a. Decision record: [ADR-0013](../../docs/adr/0013-finds-first.md). Research: R15 to R17. Where this section disagrees with the text above, this section wins.

## Step 0: done (2027-01-01)

The ranking test and the first live summaries ran. The result and the decision are in research R17. The Admin does no labelling; a private week replaces it (SC-007b).

## Design

Stages keep their order. `scored` does the checks and is the only place that Publishes; `summarized` writes.

**1. Candidates** (`matched`). `advance` returns active, unpublished, visible Stories that are less than 72 hours old or at the minimum bar, and the Pinned ones to Publish. It no longer Publishes Pinned Stories itself.

**2. Checks** (`scored`). One light query reads the stored results of all candidates. Items are loaded only for Stories that need a check, 40 at most, so the query doesn't grow with the candidate list.

   1. **Safety check**, for Stories with a GitHub repo and no result yet, or a failed one older than a day: two GitHub API calls give stars, forks, the account's age and followers, and the README gives the download signs. A pure function counts them. No answer: held.
   2. **Relevance check**, for those that pass and have no current result: README or model card, then Haiku. The README is read once: the Safety check uses up to 50,000 characters, Haiku the first 1,500. It returns the kind, a score and the unsafe flag.

| Haiku's reply | Result |
|---|---|
| Find, Big news or neither | stored with score, flag, version, time |
| Refused or unusable, twice | treated as neither, until an Item joins |
| Error, timeout, missing key, cap reached | held, asked again next run |

**3. Selection**, in the final transaction of `scored`. A pure function gets all candidates with their results, what was selected today per kind and Source, and the time. It returns the selected Stories:

- Pinned Stories that pass the Safety check.
- Finds scoring at least 55, best first, within 20 a day, 12 per Source and 2 papers. Each run may select its share of what is left of the day: the rest of the limit divided by the runs left, rounded up.
- Big news at the minimum bar and the importance mark, up to the rest of the day's 3.

The transaction stores `selected_at`. **If Lexer is live**, it also Publishes them, each with a Headline: its own from a Private summary, or a links-only one. A Story without a usable title is held until its summary is written, and Published in the statement that saves it. **If not**, each selected Story gets a `private` need and nothing is Published.

**4. Summaries** (`summarized`). Order: Published, held, then Private, within the 40-Story and 6-minute limits. The request names the kind; for a Find it asks for what it is, what a developer can do with it, and how to start if the Items say so. Validation allows 2 or 3 sentences for a Find and exactly 2 otherwise. The copied-text check skips names, versions and commands. After a failed validation, one correction call says what was wrong.

**5. Later checks** (`maintained`). Published repos have their signs checked again after 3 and 7 days, at most 20 a run. A failure hides the Story and raises one Admin alert.

**Retry cap**: a pure function takes the stored counts, the Sources now and the version of the request, and returns `haiku`, `fallback` or `stop`.

| What happened | Counts | Next |
|---|---|---|
| Haiku: fails validation, refused, cut off | Haiku + 1 | once more in a later run, then the fallback; a Private summary stops |
| Fallback: fails validation | fallback + 1 | once more in a later run, then stop |
| Error, timeout, cap, allowance used up | no change | the next mode in this run; asked again in the next run |
| Written by Haiku | both to 0 | |
| Written by the fallback | Haiku's count is kept | upgraded only if that count is below 2 |
| 2 or more new Sources since the first counted failure, or a new version | both to 0 | starts again |

Stories at `stop` cost no request and don't use up the limit of 40. After 3 calls in a row without an answer, the run stops asking that model.

**Removed**: the free check as a stand-in (ADR-0013) and the check bar setting. The free check is still computed, because `calibrate --check` compares it.

## Settings

| Key | Seed | Meaning |
|---|---|---|
| `publish.live` | **0** | 1 Publishes selected Stories. This is the launch switch; `publish.bar` no longer is |
| `publish.finds_per_day`, `publish.finds_per_source`, `publish.papers_per_day` | 20, 12, 2 | |
| `publish.find_mark` | 55 | least score of a Find |
| `publish.news_per_day`, `relevance.news_mark` | 3, 60 | |
| `relevance.pass_mark` | changes from 50 to 1, after the deploy | kept so the web admin page shows pass or fail correctly: neither is stored as 0. Changed before the deploy, the old version would pass everything |
| `safety.min_account_days`, `safety.min_stars`, `safety.max_forks`, `safety.max_followers` | 90, 100, 2, 3 | the signs in FR-018n |

For the private week `publish.bar` goes from 99 to 1, only after a run has shown that `publish.live` 0 holds everything back.

## Migration 0009

Columns on `stories`, all with defaults, no rebuild: `verdict_kind`, `verdict_unsafe`, `safety_signs`, `safety_at`, `selected_at`, `selected_as`, `summary_fallback_failures`, `summary_failure_version`, `summary_failure_sources`. `alerts` is rebuilt for the new kind `repo_unsafe`, as in 0008. It doesn't depend on 0010.

## Files

| File in `apps/pipeline` | Change |
|---|---|
| `src/domain/safety.ts` (new) | pure: counts the signs, decides when to check again |
| `src/domain/selection.ts` (new) | pure: ranks Finds, applies the daily limits, returns who is Published |
| `src/domain/summaryAttempts.ts` (new) | pure: retry cap |
| `src/domain/relevancePrompt.ts`, `src/domain/relevanceVerdict.ts` | three kinds; no free check |
| `src/domain/publication.ts`, `src/domain/storyEngine.ts` | candidates; `private` need; no Publishing in `matched` |
| `src/domain/summary.ts`, `src/domain/summaryPrompt.ts` | Find style; links-only titles without X posts |
| `src/ports/haiku.ts`, `relevanceJudge.ts`, `summarizer.ts` | shared stop-reason check |
| `src/ports/repoFacts.ts` (new) | the two GitHub calls |
| `src/store/relevance.ts`, `stories.ts`, `summary.ts` | results, one Publish transaction |
| `src/run/stages/score.ts`, `summarize.ts` | the steps above |
| `tools/calibrate` | trial of the fallback and links-only mode (FR-022d); the review for SC-007b and SC-008a |

`apps/web` keeps working unchanged. Showing Finds above Big news needs Track 2's own amendment; the stored kind is ready for it.

## Delivery

Two PRs, each proven in production before the next. Nothing is Published in either.

1. **Checks**: migration 0009 (all columns), Safety check, three kinds, selection with `publish.live` at 0, Headline with Publishing, later checks.
2. **Summaries**: Find style, correction call, retry cap, Private summaries, the trial.

Then the private week, the reviews for SC-007b, SC-007c and SC-008a, and the Admin's yes on one day's list. Each live call, merge, migration, deploy and setting needs the Admin's yes.

## Constitution Check

| # | Status | Evidence |
|---|---|---|
| I | ✅ | New terms are in `GLOSSARY.md`. ADR-0013 is accepted. |
| II | ✅ | Safety, selection, retry cap and verdict are pure modules, built test-first. |
| III | ✅ N/A | No reader flow changes. |
| IV | ✅ | Real fixtures from step 0. Each PR is proven in production. |
| V | ✅ | Same cap. At the cap nothing new is Published (ADR-0013, constitution 2.2.0). |
| VI | ✅ | Official GitHub API. README heads are already allowed. |
| VII | ✅ N/A | No reader data. From a repo owner only the count of signs is stored. |
| VIII | ✅ | No new deployable, stage or dependency. |

## Risks

- **A fake repo gets through.** SC-007c tests this on new repos before launch. The Admin can hide a Story; the daily limit keeps the number small enough to look over, and Published repos are checked again.
- **Taste is not measured.** The gate shows that Finds are usable, not that the Admin likes them. The day's list is the only check before launch, and hiding Stories is the way to correct it after.
- **Fakers adapt** by buying forks and followers. The limits are settings, and Haiku's flag is a second line.
- **Load**: up to 250 checks a day instead of about 20. At 4 in parallel, 40 checks should take under 30 seconds of the 2 minutes. The first runs start with a backlog and catch up within a day.
- **D1 queries per run**: the tests allow 200. Results of one wave are saved together. Rerun `test/run/grouping.test.ts`.
- **Publishing code** moves again. Existing publish tests change only where a rule changed.
