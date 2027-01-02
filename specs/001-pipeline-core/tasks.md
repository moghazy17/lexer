---
description: "Task list for Feature 1: Pipeline core"
---

# Tasks: Pipeline core

**Input**: `specs/001-pipeline-core/`: plan.md, spec.md, research.md, research-sources.md, data-model.md, contracts/ (modules.md, summary.schema.json, alerts.md), quickstart.md
**Read first for any task**: `GLOSSARY.md`, `.specify/memory/constitution.md`, `plan.md`, `contracts/modules.md`.

**Tests**:
- **Domain logic (Constitution II):** every domain-logic task starts with a failing Vitest test, as its own task right before the implementation task (red → green → refactor).
- **Adapters and stages:** tested with recorded fixtures and local D1. No live network or model calls in tests.
- **No e2e:** this feature has no reader-facing flow, so there are no e2e test tasks (Constitution III applies from Feature 2).

## Format: `- [ ] [ID] [P?] [Story?] [Lane] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[USn]**: the user story from spec.md
- **Lane** (`docs/PLAYBOOK.md` delegation lanes):
  - `[risky]`: Codex `gpt-6.1-sol`. Hot score, Story matching, Relevance check, budget-cap fallback, secrets, run locking.
  - `[feature]`: Codex `gpt-5.6-terra`. Source adapters, D1 queries, ports, stages.
  - `[ui]`: agy. None in this feature.
  - `[mechanical]`: agy flash. Scaffolding, config wiring, seed data.
- **Paths:** relative to the repo root. `P` = `apps/pipeline`.
- **Every task:** gets `test-guard` and `clean-code-guard`, a type check and unit tests before its commit (Constitution IV). A delegated diff is reviewed by Claude.

---

## Phase 1: Setup (shared infrastructure)

**Purpose**: monorepo, the `pipeline` Worker skeleton, and test tooling.

- [X] T001 [mechanical] Convert the root to npm workspaces in `package.json` (`"workspaces": ["apps/*", "packages/*"]`, keeping the existing e2e devDependencies). Add scripts `test`, `typecheck` (`tsc -b`) and `lint`. Add `tsconfig.base.json` (strict, ES2022, `moduleResolution: bundler`, `noUncheckedIndexedAccess`).
- [X] T002 [mechanical] Create the `P` Worker skeleton:
  - `P/package.json`: deps `fast-xml-parser`, `ulid`; devDeps `wrangler@4`, `@cloudflare/workers-types`, `vitest`, `@cloudflare/vitest-pool-workers`.
  - `P/tsconfig.json`.
  - `P/wrangler.jsonc`: name `lexer-pipeline`; `triggers.crons` `["0 */3 * * *", "17 * * * *"]`; `d1_databases` binding `DB` (database `lexer`); `ai` binding `AI`; `limits.cpu_ms` 300000; vars `AI_GATEWAY_ACCOUNT`, `AI_GATEWAY_ID`.
  - `P/src/index.ts`: a `scheduled(event, env, ctx)` handler that dispatches `event.cron` to `runPipeline` or `watchdog`. Both are stubs that throw `not implemented`.
- [X] T003 [P] [mechanical] Create `packages/shared/package.json` and `packages/shared/src/types.ts` exporting `Topic = 'Models'|'Tools'|'Repos'|'Industry'`, `SummaryMode = 'none'|'haiku'|'fallback'|'links_only'`, and a read-only `StoryRecord` type matching the `stories` columns in data-model.md.
- [X] T004 [P] [mechanical] Create `P/vitest.config.ts` with two projects:
  - `domain`: Node environment, `test/domain/**`.
  - `workers`: `@cloudflare/vitest-pool-workers`, `test/{sources,run}/**`, local D1 with `migrations/` applied before each file.
  - Benchmarks in `test/bench/**` run with `vitest bench`, not in CI.
  - Scripts `test` and `test:domain` in `P/package.json`.
- [X] T005 [P] [mechanical] Add `eslint.config.js` at the root, with `no-restricted-imports` blocking `P/src/domain/**` from importing `../run`, `../store`, `../sources` or `../ports` (pure-domain rule, plan.md Structure Decision).
- [X] T006 [P] [mechanical] Add `P/.dev.vars.example` listing `ANTHROPIC_API_KEY`, `AI_GATEWAY_TOKEN`, `X_BEARER`, `GITHUB_TOKEN`, `HF_TOKEN` and `ADMIN_ALERT_WEBHOOK`, with no values. Add `tools/calibrate/data/` to `.gitignore`.

---

## Phase 2: Foundational (blocks every user story)

**Purpose**: schema, config, HTTP, the run lock and stage framework, shared domain types, secret redaction.

- [X] T007 [feature] Write `P/migrations/0001_init.sql` creating every table, PK, UNIQUE and index in `data-model.md`: `settings`, `sources`, `watchlist`, `relevance_references`, `items`, `observations`, `star_snapshots`, `item_embeddings`, `stories`, `story_keys`, `bumps`, `baselines`, `runs`, `run_sources`, `spend`, `alerts`. Add `CHECK` constraints for enums (`stories.state`, `stories.topic`, `summary_mode`, `alerts.kind`).
- [X] T008 [P] [mechanical] Write `P/scripts/seed.ts`, run with `npm run seed:local`, plus `P/seed/{sources,watchlist,settings,relevance_references}.json`.
  - Settings defaults (research R3/R6/R7):
    - publishing and score: `publish.bar` 1.0, `hot.tau_hours` 24, `hot.rss_contribution` 0.9, `hot.cap` 1.5, `hot.map_knots` `[[0,0],[2,0.35],[5,1.4],[6,1.5]]`
    - matching and relevance: `match.t_match` 0.80, `match.t_anchor` 0.70, `relevance.threshold` 0.0, `relevance.version` "1"
    - Sources: `hn.min_points` 20
    - summaries: `summary.max_per_run` 40
    - budget: `budget.haiku_usd` 3, `budget.x_usd` 5, `budget.workers_ai_neurons_day` 10000
  - About 40 relevance reference texts across positive groups (`models`, `tools`, `repos`, `industry`) and negative groups (`politics`, `business`, `science`).
  - The 6 Source kinds, with RSS rows that each have `publisher`.
- [X] T009 [P] [feature] Failing test `P/test/domain/config.test.ts`: a list of `settings` rows becomes a frozen `Config`. Missing keys throw. `version` is a stable hash of the sorted keys and values.
- [X] T010 [feature] Implement `P/src/run/config.ts` and `P/src/store/settings.ts` to pass T009.
- [X] T011 [P] [risky] Failing test `P/test/domain/redact.test.ts`. `redactSecrets(text, knownSecrets)`:
  - removes bearer tokens, `sk-…`/`ghp_…`/`hf_…` keys, Discord webhook URLs, `?key=`/`token=` query values and any exact known secret;
  - then truncates to 300 characters (FR-035, FR-039).
- [X] T012 [risky] Implement `P/src/domain/redact.ts` to pass T011.
- [X] T013 [P] [mechanical] Create `P/src/domain/types.ts` with the shared types from `contracts/modules.md`: `Ms`, `SourceId`, `NormKey`, `Vector`, `Topic`, `Config`, `ItemFacts` (including `removed` and `contributingSourceFailed`), `StoryState`, `Baseline`, `VelocitySample`, `ReferenceSet`, `Alert`.
- [X] T014 [P] [feature] Failing test `P/test/sources/http.test.ts`. The `Http` wrapper:
  - sends `User-Agent: LexerBot/1.0 (+https://lexer.news/about)`;
  - caps concurrency per host (default 6);
  - times out after 20 s;
  - retries once on network error, 5xx, or 429 with `Retry-After` ≤ 60 s, and never otherwise;
  - surfaces the final error with the URL's secrets redacted (FR-003, FR-009a).
- [X] T015 [feature] Implement `P/src/sources/http.ts` to pass T014.
- [X] T016 [P] [feature] Implement `P/src/store/db.ts`:
  - `insertMany(table, columns, rows, onConflict)` splits rows so each statement has ≤ 100 bound parameters and ≤ 100 KB;
  - `runBatch(statements)` wraps `db.batch`.

  Test in `P/test/run/db.test.ts` against local D1 with 250 rows × 10 columns.
- [X] T017 [risky] Failing test `P/test/run/runs.test.ts`:
  - the run id comes from the scheduled 3h slot (`2026-10-25T09`);
  - a run refuses to start while another `running` row has an unexpired lease;
  - a repeat of the same slot resumes after `runs.stage`;
  - a completed slot is a no-op;
  - the lease is released on completion and on a thrown error (FR-037, FR-038).
- [X] T018 [risky] Implement `P/src/store/runs.ts` and the `P/src/run/runPipeline.ts` skeleton to pass T017. The skeleton holds the lease and runs ordered stages (`fetched` → `embedded` → `matched` → `scored` → `summarized` → `alerted`). Each stage is a function `(ctx) => Promise<void>` that commits through `runBatch` and then records `runs.stage`. For now each stage is an empty function.
- [X] T019 [P] [feature] Write `P/scripts/record.ts` (`npm run record -- <source ids>`). It calls the real Sources through `Http` and writes `P/test/fixtures/<source>/<yyyy-mm-dd>.json`. It refuses `x` unless `--allow-x-spend` is passed (quickstart.md).

**Checkpoint**: schema migrates, config loads, the run lock works, and an empty run completes.

---

## Phase 3: User Story 1 – Fresh Items from every v1 Source (P1) 🎯 MVP

**Goal**: every 3 hours, store new Items, activity observations and Star snapshots from all v1 Sources, isolating failures per Source.
**Independent test**: replaying recorded fixtures through one run stores Items from every Source. A second run stores no duplicates. Every tracked repo has a Star snapshot. A throwing Source doesn't stop the others.

- [X] T020 [US1] [feature] Define the `Source`, `FetchContext` (`now`, `known`, `recheck`, `trackedRepos`, `http`) and `FetchResult` types in `P/src/sources/source.ts`, per contracts/modules.md. Add `toRawItem()`, which:
  - strips HTML;
  - caps the title at 300 and the excerpt at 1,000 characters;
  - keeps `author` only when `sourceId === 'x'` (FR-007a);
  - rejects records with no identity or no title.

  Test in `P/test/sources/rawItem.test.ts`.
- [X] T021 [P] [US1] [feature] Failing test `P/test/sources/hn.test.ts` with fixtures (topstories plus items including a job, a dead story, a deleted story, a 19-point and a 20-point story). Assert:
  - only stories with ≥ `hn.min_points` are returned;
  - activity = `score + 2×descendants`;
  - `ctx.recheck` ids get observations;
  - re-checked deleted or dead ids are reported as removals;
  - no usernames are in the output.
- [X] T022 [US1] [feature] Implement `P/src/sources/hn.ts` to pass T021. Read `/v0/topstories.json`, then `/v0/item/{id}.json`, with concurrency ≤ 6.
- [X] T023 [P] [US1] [feature] Failing test plus contract test `P/test/sources/hfModels.test.ts`:
  - The fixture of `/api/models?sort=trendingScore&limit=50&expand[]=likes&expand[]=createdAt` must contain `id`, `likes` and `createdAt`. This pins the endpoint's shape, because it isn't in HF's OpenAPI spec.
  - Items carry `hfModel`; activity is likes; the HF token header is sent.
- [X] T024 [US1] [feature] Implement `P/src/sources/hfModels.ts` to pass T023.
- [X] T025 [P] [US1] [feature] Failing test `P/test/sources/hfPapers.test.ts`:
  - `/api/daily_papers?date=` is read for today and yesterday (UTC), with `limit=100`;
  - activity = `paper.upvotes`;
  - `githubRepo` is returned as a tracked-repo hint;
  - the same paper on both dates gives one Item.
- [X] T026 [US1] [feature] Implement `P/src/sources/hfPapers.ts` to pass T025.
- [X] T027 [P] [US1] [feature] Failing test `P/test/sources/rss.test.ts` with RSS 2.0 and Atom fixtures:
  - `source_key` = guid, or else the link;
  - excerpt from description or summary, tags stripped;
  - `If-None-Match`/`If-Modified-Since` sent from the stored ETag and Last-Modified;
  - 304 means success with nothing new;
  - activity 0;
  - `publisher` from the Source row.
- [X] T028 [US1] [feature] Implement `P/src/sources/rss.ts` (one instance per enabled `rss:*` row, using `fast-xml-parser`) to pass T027. Store the ETag and Last-Modified in `sources` through `P/src/store/sourcesState.ts`.
- [X] T029 [P] [US1] [feature] Failing test `P/test/sources/x.test.ts`:
  - `GET /2/users/{id}/tweets` with `since_id`, `exclude=replies,retweets`, `max_results=5` and `tweet.fields=created_at,public_metrics,entities`;
  - activity = `like_count + 2×repost_count`;
  - `author` = handle;
  - `costUsd` = posts returned × 0.005 + 0.01 per handle resolved through `/2/users/by/username`;
  - each post is read once: no re-check of known ids;
  - a field-name mismatch against the fixture fails loudly.
- [X] T030 [US1] [feature] Implement `P/src/sources/x.ts` to pass T029. Store the resolved `x_user_id` and the per-account `since_id` in `watchlist`.
- [X] T031 [P] [US1] [feature] Failing test `P/test/sources/github.test.ts`:
  - `/search/repositories?q=created:>{now−7d}&sort=stars&order=desc&per_page=100`, up to 3 pages;
  - Star snapshots come from search results with no extra calls;
  - `GET /repos/{o}/{r}` only for `ctx.trackedRepos` that aren't in the results, capped at 300;
  - 404 or 410 is a removal;
  - sends `User-Agent`, `Authorization` and `X-GitHub-Api-Version: 2026-03-10`.
- [X] T032 [US1] [feature] Implement `P/src/sources/github.ts` to pass T031.
- [X] T033 [US1] [feature] Failing test then implementation of `P/src/store/items.ts`, test in `P/test/run/items.test.ts`. Behaviour:
  - Items upsert on `(source_id, source_key)`.
  - An observation is inserted only when activity changed (always the first one), with `raw` holding numeric fields only (FR-007a).
  - Star snapshots are written per run.
  - `backfill` is set when `first_seen_at − published_at > 72h` (FR-008a).
  - Removals set `removed_at` and clear the title and excerpt (FR-007b).
  - `listRecheck()` returns HN ids and repos of Items in active Stories.
- [X] T034 [P] [US1] [mechanical] Write `P/scripts/clear-item.ts` (`npm run clear-item -- <item id | source:key>`). It applies the same removal as `items.ts`: set `removed_at` and clear the title and excerpt. This is how the Admin reports a deletion until Feature 2's admin page exists (FR-007b). Document it in `P/README.md` (T080).
- [X] T035 [US1] [feature] Implement the `fetched` stage in `P/src/run/stages/fetch.ts`:
  - builds every enabled Source;
  - runs them concurrently, each with a 3-minute deadline;
  - catches errors per Source, stored through `redactSecrets`;
  - writes `run_sources` and the per-Source stats in `runs.stats`, then persists through `items.ts`.

  Disabled Sources are not fetched (FR-005, FR-009, FR-009a, FR-039).
- [X] T036 [US1] [feature] Integration test `P/test/run/ingest.test.ts`, which replays all fixtures through `runPipeline` with a fake `Http`. It covers US1 scenarios 1–4:
  - Items from every Source;
  - a second run adds no duplicates and adds observations only on change;
  - Star snapshots for search and tracked repos;
  - one Source throwing while the others persist;
  - a repeat of the same slot is a no-op (FR-037);
  - a full run issues fewer than 200 D1 queries, counted with a wrapper on `env.DB` (plan.md Performance Goals).

**Checkpoint**: an MVP that collects data. Deploy with `publish.bar` set very high to start building the recorded history needed for calibration (plan.md Phase notes).

---

## Phase 4: User Story 2 – Items grouped into Stories (P1)

**Goal**: Items join Stories by identity, otherwise by similarity within 72h with the anchor gate; Items in the same run match each other.
**Independent test**: a labelled Item set with fixture vectors produces the expected Stories, and a closed Story produces a linked new Story.

- [X] T037 [P] [US2] [risky] Failing test `P/test/domain/canonicalUrl.test.ts`, a table test of research R9:
  - lowercased scheme and host, `www.` dropped;
  - fragment, `utm_*`, `ref`, `ref_src`, `fbclid`, `gclid` and `si` dropped; trailing slash dropped; query sorted;
  - `github.com/o/r/...` → repo `o/r`;
  - `huggingface.co/org/model` → model; `huggingface.co/papers/...` is not a model;
  - `arxiv.org/abs|pdf/{id}vN` → the abs URL without a version.
- [X] T038 [US2] [risky] Implement `P/src/domain/canonicalUrl.ts` to pass T037.
- [X] T039 [P] [US2] [risky] Failing test `P/test/domain/matching.test.ts` for `decideMatch`:
  - identity order url → repo → model, against active Stories only;
  - a similarity join needs `max sim ≥ t_match` **and** `anchor sim ≥ t_anchor`;
  - only Items in `[now−72h, now]` count;
  - the best `max sim` wins, ties go to the smaller Story id;
  - a chain-drift case (a high max via one tangential Item, low anchor) is rejected;
  - a closed Story's identity or similarity gives `new` with `previousStoryId`;
  - a merged Story's keys route to `merged_into`.
- [X] T040 [US2] [risky] Implement `P/src/domain/matching.ts`, plus `CandidatePool` with exact cosine over `Float32Array`, to pass T039.
- [X] T041 [US2] [risky] Failing test `P/test/domain/storyEngine.grouping.test.ts` for the grouping slice of `advance`:
  - arrivals are processed in `(firstSeenAt, id)` order;
  - an arrival assigned earlier is a candidate for later arrivals in the same call;
  - new Story ids derive from the anchor Item id, so they're deterministic;
  - Stories are never merged automatically;
  - FR-011a: an arrival without a vector gets an identity match, or else waits, and after `embed_attempts ≥ 3` starts its own Story;
  - wrong vector dimension or model version throws.
- [X] T042 [US2] [risky] Implement the grouping part of `P/src/domain/storyEngine.ts` (`advance` returning `assignments` and `newStories`) to pass T041.
- [X] T043 [P] [US2] [feature] Implement the `Embedder` port in `P/src/ports/embedder.ts`:
  - Workers AI `@cf/baai/bge-m3`, batches of 50;
  - text = `title + "\n" + excerpt[0:500]`;
  - L2-normalizes the output and exposes `version` (`bge-m3@1`, recipe `t+e500@1`);
  - returns per-Item failures instead of throwing for the whole batch.

  Test with a fake `AI` binding in `P/test/run/embedder.test.ts`.
- [X] T044 [US2] [feature] Implement the D1 side in `P/src/store/stories.ts`:
  - `loadEngineInput(now, cfg)` loads active Stories, `story_keys`, the 72h vectors as `Float32Array`s from BLOBs, closed Stories that can still be linked, and the Items waiting for an embedding;
  - `persistGrouping(result)` writes `items.story_id`, new `stories` (with `anchor_item_id` and `previous_story_id`), `story_keys`, `item_embeddings` and `embed_attempts`.

  Test in `P/test/run/stories.test.ts`.
- [X] T045 [US2] [feature] Implement the `embedded` and `matched` stages in `P/src/run/stages/embed.ts` and `P/src/run/stages/match.ts`. Both stages merge their counts (Items embedded, Items waiting for an embedding, Stories created) into `runs.stats` (FR-039). Then write the integration test `P/test/run/grouping.test.ts` with fixture vectors, covering US2 scenarios 1–5 and the "one Item matches two Stories" edge case.
- [X] T046 [US2] [risky] Benchmark `P/test/bench/engine.bench.ts`: `advance` with 300 arrivals against 7,200 random normalized vectors. Record CPU time and peak memory in `research.md` R4. If CPU exceeds 10 s, open a follow-up to use an int8-quantized cosine (ADR-0007).

**Checkpoint**: Items group into Stories every run.

---

## Phase 5: User Story 3 – Hot score and Published Stories (P1)

**Goal**: every active Story has a Hot score, a Relevance check result and a Published decision, with Hide > Pin > Relevance check > bar.
**Independent test**: fixed activity histories give the expected ordering, Publish decisions, decay and RSS behaviour, without bindings.

- [X] T047 [P] [US3] [risky] Failing test `P/test/domain/relevance.test.ts`:
  - `referenceSimilarity` = max cosine to the positive and negative references;
  - `checkRelevance` score = mean of `relPos − relNeg`, relevant when ≥ threshold;
  - one tangential Item can't carry an off-topic Story;
  - boundary pairs (AI regulation is relevant; unrelated politics that names an AI company is not) using fixture vectors.
- [X] T048 [US3] [risky] Implement `P/src/domain/relevance.ts` to pass T047.
- [X] T049 [P] [US3] [risky] Failing test `P/test/domain/hotScore.test.ts` (research R3, contracts/modules.md):
  - Starting-value inequalities: `r < T`; `r·e^(−6/τ) + o ≥ T`; `o < T ≤ e ≤ c`.
  - US3 scenarios 1–3: a low-baseline Source beats a high-baseline one, three Sources beat one, and scores decay with no activity.
  - Observations: repeated ones add nothing; only positive deltas count.
  - RSS and backfill: RSS adds once per publisher, and two feeds from one publisher count once (FR-015b). Backfill Items count only later deltas (FR-008a). Removed Items count 0.
  - X: per-account velocity per hour since posting, with a minimum age.
  - `fitBaselines`: window `[now−15d, now−24h)`, shrinkage toward the prior when `n` is small, MAD floor.
  - Explainability: the breakdown sums to `hot`.
- [X] T050 [US3] [risky] Implement `P/src/domain/hotScore.ts` (`fitBaselines`, `hotScore`) to pass T049.
- [X] T051 [P] [US3] [risky] Failing test `P/test/domain/publication.test.ts` for `decidePublication`:
  - precedence Hide > Pin > Relevance check > bar (FR-018b);
  - Published is sticky (FR-017);
  - Pinned Stories are Published even when they fail the Relevance check;
  - `summaryNeed` is `first` on first Publish, `rewrite` when ≥ 2 publisher-deduped Sources are new since `sourcesAtSummary`, `upgrade` for `fallback`/`links_only` while active, and none when one new Source or only existing Sources add Items.
- [X] T052 [US3] [risky] Implement `P/src/domain/publication.ts` to pass T051.
- [X] T053 [US3] [risky] Extend `advance` in `P/src/domain/storyEngine.ts` with baselines, scores, Relevance check, `publish` and `summaryNeeds`. Test first in `P/test/domain/storyEngine.scoring.test.ts`, covering US3 scenarios 1–11, the off-topic and boundary edge cases, and FR-011a's rule that a Story without an embedding is not relevant.
- [X] T054 [US3] [feature] Relevance cache:
  - On embed, compute `rel_pos`/`rel_neg` for new Items.
  - Embed `relevance_references` rows that have no vector.
  - When `relevance.version` changes, recompute every cached value in the 72h window.

  Files: `P/src/run/stages/embed.ts`, `P/src/store/stories.ts`.
- [X] T055 [US3] [feature] Implement the `scored` stage in `P/src/run/stages/score.ts`. It persists `hot_score`, `hot_breakdown`, `relevant`, `relevance_score`, `published_at` (set once only) and `baselines`, and merges the count of newly Published Stories into `runs.stats` (FR-039). Integration test `P/test/run/publish.test.ts`: Published is set once and never cleared, and a hidden Story is never Published but still gets Items.

**Checkpoint**: Published Stories exist (still without summaries).

---

## Phase 6: User Story 4 – Summaries for Published Stories (P2)

**Goal**: newly Published Stories get a validated Headline, a 2-sentence summary, a Topic and key names from Haiku, rewritten only when 2+ new Sources join.
**Independent test**: with a recorded Haiku response, the fields are stored; one new Source gives no rewrite, a second new Source gives a rewrite, and malformed output is rejected and retried.

- [X] T056 [P] [US4] [risky] Failing test `P/test/domain/summary.test.ts`:
  - `validateSummary(raw, input)` rejects output where any run of 8 or more consecutive words appears verbatim in the input text, case and punctuation ignored (FR-024, SC-008, Constitution VI).
  - It drops key names that don't appear in the input text, case-insensitive; an output left with no key names is still valid (FR-022).
  - `validateSummary` enforces `contracts/summary.schema.json` (all fields; Topic enum; headline 8–110 characters; summary 40–480 characters and exactly 2 sentences, so abbreviations like "e.g." and "v1.5" don't count as a break; key names ≤ 8, unique, ≤ 60 characters).
  - `linksOnly` picks the clearest Item title and strips clickbait markers (`!`, ALL-CAPS words, "you won't believe", leading "Show HN:"/"Ask HN:").
- [X] T057 [US4] [risky] Implement `P/src/domain/summary.ts` to pass T056.
- [X] T058 [P] [US4] [feature] Implement `P/src/run/summaryInput.ts`, with tests in `P/test/run/summaryInput.test.ts`. It builds `SummaryInput` from:
  - Item titles and excerpts, each ≤ 1,000 characters;
  - the README head from `GET /repos/{o}/{r}/readme`, ≤ 1,500 characters;
  - the model-card head from HF `https://huggingface.co/{model}/resolve/main/README.md`, ≤ 1,500 characters;
  - the top 3 HN comments, each ≤ 300 characters, usernames removed (FR-024).

  Nothing else goes in.
- [X] T059 [P] [US4] [risky] Failing snapshot test `P/test/domain/summaryPrompt.test.ts`, then implement `P/src/domain/summaryPrompt.ts`. `buildPrompt(input: SummaryInput)` returns `{ system, user }`, shared by Haiku and Gemma.
  - The system prompt defines the four Topics (Models: model releases and weights; Tools: dev tools, apps, frameworks; Repos: a GitHub repo is the subject; Industry: companies, funding, policy, people).
  - Rules: English only; Lexer's own words, never copying sentences from the input; a neutral, non-clickbait Headline that is not an Item title; exactly 2 sentences; key names only from the input.
  - The system prompt is ≥ 512 tokens so Haiku can cache it. Input text is fenced as data, not instructions.
  - Test: a snapshot of the prompt, the fencing of the input, and no commenter usernames passing through (FR-022, FR-024, FR-026).
- [X] T060 [US4] [feature] Implement the Haiku `Summarizer` adapter in `P/src/ports/summarizer.ts`:
  - `POST https://gateway.ai.cloudflare.com/v1/{acct}/{gw}/anthropic/v1/messages` with model `claude-haiku-5-5`, low effort, and the prompt from `summaryPrompt.ts`;
  - `output_config.format` = `json_schema` from `summary.schema.json`, with `minLength`/`maxLength`/`maxItems` stripped;
  - returns `{ raw, costUsd }` from `usage` × $0.10 per MTok input and $0.50 per MTok output.

  Test with a recorded response in `P/test/run/summarizer.test.ts`.
- [X] T061 [P] [US4] [risky] Failing test `P/test/domain/budget.haiku.test.ts`: `decide` refuses when `spent + estimate > cap`; periods are UTC calendar months (`2026-10`); `capReachedNow` is true only on the first refusal of a period.
- [X] T062 [US4] [risky] Implement the Haiku path of `P/src/domain/budget.ts`, and `P/src/store/spend.ts` (read the period ledger; add actual cost after each call), to pass T061.
- [X] T063 [US4] [feature] Implement the `summarized` stage in `P/src/run/stages/summarize.ts`:
  - takes `summaryNeeds` by Hot score, at most `summary.max_per_run` (FR-029a);
  - checks the budget, calls Haiku and validates the output;
  - stores the fields, `summary_mode='haiku'`, `summary_sources` and `summarized_at`;
  - on invalid output, increments `summary_failures` and leaves the Story for the next run (FR-025);
  - merges the counts of summaries written, rejected and deferred, by mode, into `runs.stats` (FR-039).

  Integration test `P/test/run/summarize.test.ts`, covering US4 scenarios 1–6.

**Checkpoint**: Published Stories have summaries.

---

## Phase 7: User Story 5 – Graceful degradation on budget caps (P2)

**Goal**: caps never fail a run. The chain is Haiku → Gemma → links-only; X is skipped until next month; Workers AI never goes into overage; one alert per cap.
**Independent test**: simulate each cap (Haiku, X, Workers AI daily) and a month rollover; the run completes with the expected fallback.

- [X] T064 [US5] [risky] Failing test `P/test/domain/budget.test.ts`, extending T061:
  - `chooseSummarizer` gives Haiku when allowed, else `fallback` if healthy and Workers AI use is under 80% of the day, else `links_only`.
  - X `decide` per account read, including lookups (FR-031).
  - Workers AI daily Neuron periods (`2026-10-25`): fallback summaries stop at 80% and embeddings at 95% (FR-031a).
  - Month rollover resets caps (FR-033a).
- [X] T065 [US5] [risky] Complete `P/src/domain/budget.ts` to pass T064.
- [X] T066 [P] [US5] [feature] Add the Gemma `Summarizer` adapter to `P/src/ports/summarizer.ts`: Workers AI `@cf/google/gemma-4-26b-a4b-it` with the prompt from `summaryPrompt.ts` and `response_format` `json_schema`, recording the Neurons reported. Test with a fake `AI` binding: output that fails validation once makes the fallback "unavailable" for that Story in this run (FR-029).
- [X] T067 [US5] [feature] Wire the guards into the stages:
  - **Fetch:** an X account read is refused when over budget. The rest of X is then `skipped_cap` in `run_sources`, with the streak unchanged.
  - **Embed:** above the 95% Workers AI guard, Items wait (FR-011a).
  - **Summarize:**
    - mode comes from `chooseSummarizer`;
    - the links-only path stores the `linksOnly` Headline and marks the Story as awaiting a summary (FR-029);
    - upgrades run highest Hot score first, and a Story closed while waiting keeps its mode (FR-030);
    - actual spend is recorded per call.
  - **Alerts:** a `cap_reached` alert is queued on `capReachedNow` (FR-033).
  - **Run stats:** month-to-date and day spend are written to `runs.stats` (FR-033b).

  Files: `P/src/run/stages/{fetch,embed,summarize}.ts`.
- [X] T068 [US5] [feature] Integration test `P/test/run/budget.test.ts`, covering:
  - US5 scenarios 1–5;
  - a cap hit partway through a run;
  - month rollover (X resumes, cap alerts close silently, upgrades start);
  - SC-004: the ledger never exceeds a cap in a simulated month of 240 runs with a bursty load.

**Checkpoint**: the budget is enforced end to end.

---

## Phase 8: User Story 6 – Bump and Story lifetime (P2)

**Goal**: Bumps record activity at most once per run per Story. Stories close after 7 days of inactivity, but not while a contributing Source is failing. Closed Stories link to their successor.
**Independent test**: with a controlled clock and activity sequences, the Bump timeline and closure behave as specified.

- [X] T069 [P] [US6] [risky] Failing test `P/test/domain/lifetime.test.ts` for `advanceLifetime`:
  - a new Item gives `new_item`; rising activity gives `activity`; at most one Bump per run;
  - unchanged activity gives no Bump;
  - `now − lastActivityAt ≥ 7d` closes the Story, except when `contributingSourceFailed` (FR-028);
  - Pinned Stories close too;
  - a closed Story never Bumps;
  - Bumps never refresh old Hot score evidence (integration with hotScore fixtures).
- [X] T070 [US6] [risky] Implement `P/src/domain/lifetime.ts` to pass T069.
- [X] T071 [US6] [risky] Integrate lifetime into `advance` (`bumps`, `closures`), with `contributingSourceFailed` taken from this run's `run_sources`. Test first in `P/test/domain/storyEngine.lifetime.test.ts`, covering US6 scenarios 1–4 and the "long Source outage" edge case.
- [X] T072 [US6] [feature] Persist `bumps`, `last_activity_at`, `state`, `closed_at` in `P/src/store/stories.ts`. Add `P/src/run/stages/maintain.ts`, run after `scored`, which:
  - clears the text of X Items 30 days after their Story closes (FR-007b);
  - deletes `item_embeddings` of Stories closed more than 30 days ago (research R10).

  Bumps and closures are merged into `runs.stats` (FR-039).

  Integration test `P/test/run/lifetime.test.ts`.

**Checkpoint**: Stories have full lifecycles.

---

## Phase 9: User Story 7 – Admin alerts on Source failures (P3)

**Goal**: one alert on a Source's 3rd consecutive failure and one recovery notice; a watchdog alert after 9h with no completed run; all alerts in a run sent as one message; failed sends retried.
**Independent test**: simulate 1–4 failures, recovery, skipped runs and a stalled pipeline, then count the messages sent.

- [X] T073 [P] [US7] [risky] Failing test `P/test/domain/health.test.ts`:
  - `nextSourceHealth`: an alert on exactly the 3rd consecutive failure; none for the same streak afterwards; a recovery notice on the first success after an alert; a single failure then success gives nothing; `skipped` leaves the streak unchanged (FR-034, FR-035).
  - `watchdog`: one alert at ≥ 9h since the last completed run, none while open, a recovery notice when a run completes (FR-035a).
- [X] T074 [US7] [risky] Implement `P/src/domain/health.ts` to pass T073.
- [X] T075 [P] [US7] [feature] Implement the Discord `Alerter` in `P/src/ports/alerter.ts`:
  - formats `Alert[]` into one message per `contracts/alerts.md`, one line each;
  - splits into the fewest messages under 2,000 characters;
  - a non-2xx response throws.

  Test in `P/test/run/alerter.test.ts`.
- [X] T076 [US7] [feature] Implement the alert outbox in `P/src/store/alerts.ts`:
  - open, resolve and pending queries;
  - `sent_at` is set only after 2xx (FR-036a).

  Then implement the `alerted` stage in `P/src/run/stages/alert.ts`. It updates Source health from `run_sources`, resolves an open `pipeline_stalled` alert by queueing `pipeline_recovered` (FR-035a), and sends all pending alerts in one `send` (FR-035b). A send failure never fails the run.
- [X] T077 [US7] [feature] Implement `watchdog(env)` in `P/src/run/watchdog.ts`, wired to the `17 * * * *` branch in `P/src/index.ts`. It reads the last completed run, applies `health.watchdog` and flushes pending alerts. Integration test `P/test/run/alerts.test.ts`, covering US7 scenarios 1–5, many Sources failing in one run giving one message, and secrets redacted in the message.

**Checkpoint**: the Admin is told about every failure mode in the spec.

---

## Phase 10: Polish, calibration and launch

- [X] T078 [feature] Write `tools/calibrate/` (`package.json`, `src/calibrate.ts`, `npm run calibrate`). It:
  - loads a D1 SQL dump and `labels.jsonl`;
  - replays `storyEngine.advance` run by run over a grid of `match.t_match`, `match.t_anchor`, `relevance.threshold`, `hot.map_knots` and `publish.bar`;
  - prints matching accuracy and duplicate rate (SC-003), relevance precision and recall (SC-007a) and Published per day (SC-009).

  Pure-domain imports only.
- [X] T079 [P] [mechanical] Create the `tools/calibrate/labels.jsonl` format (`item_id`, `story_label`, `on_topic`, `boundary_pair`) with 20 example rows and a `tools/calibrate/README.md` explaining labelling. The Admin labels the 100+ real Items after 3–5 days of recorded runs.
- [X] T080 [P] [mechanical] Write `apps/pipeline/README.md`: what each stage does, how to run, test, record fixtures, calibrate and change settings (from quickstart.md). Run `docs-guard` on it.
- [X] T081 [feature] Run quickstart.md end to end locally (`wrangler dev --test-scheduled`, both crons, inspect `runs`). Fix any drift between quickstart.md and the code.
- [X] T082 [mechanical] Launch checklist in `specs/001-pipeline-core/launch.md`:
  1. Set the X Developer Console spending limit to $5.
  2. Add an AI Gateway spend-limit rule for `anthropic` slightly above $3.
  3. Run `wrangler secret put` for each secret.
  4. Deploy with `publish.bar=99`.
  5. Wait 3–5 days, then label and calibrate (T078–T079).
  6. Set the calibrated settings.
  7. Confirm the X Developer Agreement deletion terms against FR-007b (research R13).
  8. Before each release, spot-check 20 Published Stories for copied article text (SC-008).
- [X] T083 [risky] Final review: `/code-review` against `main`, `test-guard` across `P/test/**`, `clean-code-guard` across `P/src/**`, `tsc -b`, all Vitest projects green, and a check that `P/src/domain/**` has no forbidden imports.

---

## Phase 11: Haiku Relevance check (amendment 2026-12-27)

Read first: plan.md "Amendment 2026-12-27", ADR-0011, spec FR-018a to FR-018j, `contracts/modules.md` (relevanceVerdict, RelevanceJudge), `data-model.md` (`stories`).

**Lanes in this phase**: `[risky]` Codex `gpt-6.2-sol` medium · `[feature]` Cursor `grok-4.7` · `[mechanical]` OpenCode `zai-coding-plan/glm-5.4`, also for test-only tasks.

**Goal**: every Story near the bar gets a stored Haiku verdict before it can be Published, inside the $3 cap.

**Independent test**: a run with a fake judge and local D1 Publishes the Story that passes, keeps the one that fails, holds the one without an answer, and a second run pays for nothing that already has a verdict.

### Foundation

- [X] T084 [risky] Write `P/migrations/0008_relevance_verdict.sql`: add the `verdict_*` and `published_by` columns to `stories` with `ALTER TABLE ... ADD COLUMN` (no table rebuild), and add `relevance_unavailable` and `relevance_recovered` to the `alerts.kind` CHECK the way `0005_alert_kinds.sql` does. Existing rows and the open-alert index must survive; prove both in `P/test/run/db.test.ts`.
- [X] T085 [risky] Add `relevance.check_bar` (1), `relevance.pass_mark` (40 until T096) and `relevance.max_checks_per_run` (40) to `P/seed/settings.json`, `Config` in `P/src/domain/types.ts` and `P/src/domain/config.ts`. Test first in `P/test/domain/config.test.ts`. Existing settings must not change: `npm run deploy` inserts only missing ones.
- [X] T086 [risky] Refactor without changing behaviour: move the Haiku request, cost reading and response parsing from `P/src/ports/summarizer.ts` to `P/src/ports/haiku.ts`, and the reserve, call and correct steps from `P/src/run/stages/summarize.ts` to `P/src/run/haikuBudget.ts`. The existing `P/test/run/{summarizer,summarize,spend,budget}.test.ts` must pass without edits to their assertions.

### Domain rules (red → green)

- [X] T087 [US3] [risky] Failing test `P/test/domain/relevanceVerdict.test.ts` for `decideFromStored` and `decideFromReply` (FR-018e, FR-018g, FR-018h):
  - no verdict, or another version: ask; pass or fail exactly at the pass mark; changing the pass mark re-judges without asking;
  - a failed verdict is asked again only when stale; a passed one never is;
  - no answer: hold and leave the stored verdict unchanged;
  - 1st unusable answer: hold; 2nd for the same version: the free check decides; an Item joining or a new version allows another ask;
  - cap: the free check decides and nothing is stored;
  - an earlier Haiku rejection, of any version, is never overturned by the free check.
- [X] T088 [US3] [risky] Implement `P/src/domain/relevanceVerdict.ts` to pass T087.
- [X] T089 [US3] [risky] Test first in `P/test/domain/relevancePrompt.test.ts`, then implement `P/src/domain/relevancePrompt.ts`, (FR-018a, FR-018d), starting from the second prompt in `D:/Projects/lexer/tools/calibrate/data/experiments/haiku2.mjs`:
  - founding Item plus the 4 newest; excerpts cut to 500 characters, link paths to 80, no query string; only the host for links to X; removed and cleared Items left out; nothing to send when no text is left;
  - Item text fenced and escaped the way `summaryPrompt.ts` does it;
  - an answer is valid only as an integer from 0 to 100;
  - `RELEVANCE_PROMPT_VERSION` changes when the prompt, model or request options change.
- [X] T090 [US3] [risky] Test first in `P/test/domain/storyEngine.scoring.test.ts`, then change `advance` in `P/src/domain/storyEngine.ts`: Publish only Pinned Stories, and return `candidates` (active, unpublished, un-Pinned, visible, Hot score ≥ the lower of check bar and minimum bar, hottest first; FR-018b, FR-018c). The free check is still computed and returned in `scores` (FR-018i). Summary needs of already Published Stories stay the same. Change existing assertions only where they expected Publishing by the free check. `tools/calibrate` must still type check and pass its tests.

### Stage and storage

- [X] T091 [US3] [risky] First the orchestrator records one real answer through AI Gateway (under $0.001, part of the $0.20) as `P/test/fixtures/haiku/relevance-response.json`, sanitized, with its date in `P/README.md`. Then implement `P/src/ports/relevanceJudge.ts` on `P/src/ports/haiku.ts`. Tests in `P/test/run/relevanceJudge.test.ts`: a score; `refusal`, `max_tokens`, `schema_enforcement_failed` and malformed JSON are unusable but still billed; HTTP errors, timeouts and a missing key are no answer, with cost 0 only for confirmed free rejections. Pass the request through a real `Request` (AGENTS.md, Fakes hide Workers limits).
- [X] T092 [US3] [risky] In `P/src/store/stories.ts`, save `candidates` in `runs.stats`, set `verdict_stale = 1` for un-Published Stories that gain an Item, and set `published_by = 'pin'` for Pinned ones, all in the existing match transaction. Write `P/src/store/relevance.ts`: read candidates with their Items (re-checking hidden, Pinned, merged and Published), save one verdict, and one final transaction that Publishes, sets `published_by`, adds `first` summary needs and stats, and records stage `scored`.
- [X] T093 [US3] [US5] [risky] Implement the check in `P/src/run/stages/score.ts` (FR-018c, FR-018f, FR-029, FR-039): up to `max_checks_per_run` asks, hottest first, 4 at once, 20 seconds each, 2 minutes in total, each paid through `P/src/run/haikuBudget.ts`. A story past a limit is held. Record `relevance: { asked, answered, passed, failed, held, free }` in `runs.stats`. Integration tests in `P/test/run/relevance.test.ts`:
  - US3 scenarios 6, 7 and 11 to 17;
  - a crash after some verdicts, then a resume: no second paid call for them, and each Story Published once;
  - a cap reached halfway, with one cap alert; parallel calls never pass the cap;
  - a limit of 0 asks nothing and holds; a Story Published here is summarized in the same run.

### Alert

- [X] T094 [US7] [feature] Test first in `P/test/domain/health.test.ts`, then add `relevanceCheckAlert` to `P/src/domain/health.ts` (FR-018j). Wire it in `P/src/run/stages/alert.ts`, reading the last 3 runs whose `runs.stats` show `relevance.asked > 0`. Add both messages and the new cap wording from `contracts/alerts.md` to `P/src/ports/alerter.ts`, and close the open alert on recovery in `P/src/store/alerts.ts`. Cover it in `P/test/run/alerts.test.ts`: opens once at the 3rd run, stays silent after, ignores runs that asked nothing, recovers once.

### Tuning

- [X] T095 [mechanical] Write `tools/calibrate/src/judge.ts` and the root script `judge`: score labelled Items from a D1 dump with the production prompt and `P/src/ports/haiku.ts` through AI Gateway. It splits the labels into two fixed halves by a hash of the Item id, prints rejected and lost shares per pass mark for each half, plus refusals, tokens and cost, and stops before spending more than `--max-usd`. Results go to `tools/calibrate/data/` (gitignored). Test the split, metrics and spend stop in `tools/calibrate/test/judge.test.ts` with a fake judge. Document it in `tools/calibrate/README.md`.
- [X] T096 [US3] Orchestrator: run `judge` for at most 4 rounds and $0.20 in total, tuning on one half and reading the other once per round. Set the wording in `P/src/domain/relevancePrompt.ts` and `relevance.pass_mark` in `P/seed/settings.json`, and write the numbers to `research.md` R14.

### Finish

- [X] T097 [P] [mechanical] Update `apps/pipeline/README.md` (stages, settings), `docs/PLAYBOOK.md` step A9 and `specs/001-pipeline-core/launch.md` for the new check, then run `npm run playbook`. Run `docs-guard`.
- [X] T098 Orchestrator: merge `main`, run `test-guard`, `clean-code-guard` and `/code-review` on the diff against `main`, type check, lint and the affected tests, then open the PR.
- [X] T099 Orchestrator, each step after the Admin's yes: merge, apply migration 0008, deploy, and check the next run: `stats.relevance`, stored verdicts, Haiku spend, and that nothing was Published.
- [X] T100 [US3] Closed 2027-01-01 without a result: the Admin labelled 120 Stories by interest, which doesn't measure SC-007a (research R16). Replaced by T127 to T131. Was: Orchestrator prepares, the Admin labels: 100 fresh Stories (at least 30 off-topic) without Haiku's score shown. Add them to `tools/calibrate/labels.jsonl`, compare with the stored verdicts and record SC-007a in `docs/PLAYBOOK.md`.

**Order**: T084 → T085 → T086 first. T087 → T088 and T089 can run beside T086. T090 needs T085. T091 needs T086 and T089. T092 needs T084 and T090. T093 needs T088, T091 and T092. T094 needs T084, and T093 for its stats. T095 needs T089 and T086; T096 needs T095. Delegates share one worktree, so run one at a time unless their files don't overlap.

**Checkpoint**: verdicts are stored in production at a bar of 99, and SC-007a is measured on fresh labels.

---

## Phase 12: Finds first and Private summaries (Amendment 2027-01-01)

**Goal**: Lexer selects the best Finds and the biggest Big news, stops fake repos, and writes their summaries, all in private.
**Independent test**: with recorded Stories and repos and a fake Haiku, a run with `publish.live` 0 selects within the limits, writes Private summaries and Publishes nothing; the same run with 1 Publishes each selected Story with a Headline.
**Read first**: spec.md sessions of 2026-12-29 and 2027-01-01, User Story 8, FR-018k to FR-018r, FR-022a to FR-022e, FR-025a to FR-025c; the plan amendment of 2027-01-01; ADR-0013; research R16 and R17.

### PR 1: checks and selection

- [X] T101 [risky] Write `P/migrations/0009_finds_and_summary_attempts.sql`: the `stories` columns in data-model.md and the alert kind `repo_unsafe` (rebuild `alerts` as 0008 does). Test in `P/test/run/db.test.ts` that old rows keep their values and get the defaults.
- [X] T102 [P] [risky] Add `publish.live` (0), `publish.finds_per_day` (20), `publish.finds_per_source` (12), `publish.papers_per_day` (2), `publish.find_mark` (55), `publish.news_per_day` (3), `relevance.news_mark` (60) and `safety.*` (90, 100, 2, 3) to `P/seed/settings.json`, `P/src/domain/types.ts` and `P/src/domain/config.ts`, test first in `P/test/domain/config.test.ts`. A missing or malformed `publish.live` reads as not live.
- [X] T103 [P] [US8] [risky] Failing test `P/test/domain/safety.test.ts` for FR-018n: each sign exactly at its limit; 1 sign passes, 2 fail; Haiku's flag, a download password or advice to turn off security software fails alone; links to the repo's own releases and to npm, PyPI, crates.io, Docker Hub and Hugging Face are no sign; when to check again (daily under 7 days; 3 and 7 days after Publishing). Include the facts of the fake `unsloth` copy.
- [X] T104 [US8] [risky] Implement `P/src/domain/safety.ts` until T103 passes.
- [X] T105 [P] [US8] [risky] Failing test `P/test/domain/selection.test.ts` for FR-018m, FR-018o and FR-018r: order by score, then newest; score 54 and 55; limits per day, per Source and for papers; the share of each run, including the last run of the day and a missed run; never filled with lower scores; Big news needs bar and mark; Pinned needs only the Safety check; hidden never; not live selects but doesn't Publish; over 72 hours old is out unless an Item joined.
- [X] T106 [US8] [risky] Implement `P/src/domain/selection.ts` until T105 passes.
- [X] T107 [P] [US8] [risky] Change `P/test/domain/relevancePrompt.test.ts` and `relevanceVerdict.test.ts` first, then `P/src/domain/relevancePrompt.ts` and `relevanceVerdict.ts`: three kinds, score, unsafe flag; README or model-card head of at most 1,500 characters, treated as data; "no use can be named" is not a Find; the cap holds; two unusable answers mean neither; no free check (ADR-0013). Start from the wording tested in research R17.
- [X] T108 [P] [US4] [risky] Failing tests, then code, in `P/src/domain/summary.ts`: `linksOnly` uses only titles of Items that are not X posts and still have text, and returns nothing otherwise (FR-022b).
- [X] T109 [US8] [feature] Write `P/src/ports/repoFacts.ts` and `P/test/run/repoFacts.test.ts`: stars, forks, account age and followers from the two GitHub calls, and the README once for both checks (up to 50,000 characters; Haiku gets the first 1,500). Real recorded responses as fixtures, with owner names replaced. 404, rate limit and timeout give "no answer". Pass the request through a real `Request`.
- [X] T110 [US8] [risky] Move the stop-reason check from `P/src/ports/relevanceJudge.ts` to `P/src/ports/haiku.ts` and return the three kinds from the judge. Update `P/test/run/relevanceJudge.test.ts` with a real recorded response.
- [X] T111 [US8] [risky] In `P/src/domain/storyEngine.ts` and `P/src/store/stories.ts`, return new candidates (under 72 hours or at the bar) and record Pinned Stories instead of Publishing them. Tests first in `storyEngine.scoring.test.ts` and `publish.test.ts`.
- [X] T112 [US8] [risky] In `P/src/store/relevance.ts`: a light query for stored results, Items only for Stories to check, wave saves, and the final transaction with `selected_at`, Publishing and Headline in one statement. Compare the SQLite time of both queries with the old one on the production export and note it in the PR.
- [X] T113 [US8] [risky] Rewrite the steps of `P/src/run/stages/score.ts`: Safety check, Relevance check, selection. Keep resume, the 2-minute limit and the budget path. Extend `P/test/run/relevance.test.ts`: resume after each step, GitHub down, cap reached, 250 new Stories over several runs, `publish.live` 0 and 1, no Published Story without a Headline.
- [X] T114 [US8] [risky] Later checks in `P/src/run/stages/maintain.ts`: 3 and 7 days, at most 20 a run, hide and raise `repo_unsafe` in one transaction (`P/src/domain/health.ts`, `P/src/ports/alerter.ts`). An unhidden Story is not checked again. Test in `P/test/run/alerts.test.ts`.
- [X] T115 [US8] [feature] Count per run in `stats`: stopped by the Safety check, each kind, selected per kind and Source, held for a Headline (FR-039). Keep `tools/calibrate` `--check` working.
- [X] T116 [mechanical] Update `apps/pipeline/README.md`, `launch.md` and `contracts/modules.md`. Run `docs-guard`.
- [X] T117 Orchestrator: merge `main`; run `test/run/grouping.test.ts` for the limit of 200 D1 queries; run `test-guard`, `clean-code-guard`, `/code-review` and `/security-review`; open PR 1.
- [X] T118 Orchestrator, each step after the Admin's yes: merge, migration 0009, deploy, then `relevance.pass_mark` to 1. Check the next run: kinds, signs, selection, Haiku spend, run time, and that nothing was Published.

### PR 2: summaries

- [X] T119 [P] [US4] [risky] Failing test `P/test/domain/summaryAttempts.test.ts` for the table in the plan (FR-025a), then `P/src/domain/summaryAttempts.ts`.
- [X] T120 [P] [US4] [risky] Tests first, then `P/src/domain/summaryPrompt.ts` and `summary.ts`: Find style, 2 or 3 sentences, request version, and a copied-text check that skips names, versions and commands (FR-022e, FR-025c). A copied plain sentence must still fail. Read the `claude-api` skill before changing the request.
- [ ] T121 [US4] [risky] `P/src/ports/summarizer.ts`: refused and cut-off answers are unusable; replace `test/fixtures/haiku/summary-response.json` with the real response recorded on 2027-01-01 and add a recorded fallback response.
- [ ] T122 [US4] [risky] `P/src/store/summary.ts`: needs with Sources and counts in one query; saving a held Story's summary Publishes it only if Lexer is live and the Story is still eligible.
- [ ] T123 [US4] [risky] `P/src/run/stages/summarize.ts`: order Published, held, Private; one correction call; retry cap; stop a model after 3 calls without an answer; counts per mode, Private and reason. Test caps, outage, resume and the ledger in `P/test/run/summarize.test.ts`.
- [ ] T124 [US4] Orchestrator, after the Admin's yes to the cost (at most $0.10): tune the wording on recorded Finds until at least 90% end in a valid summary. Write the numbers to research R17.
- [ ] T125 [P] [US5] [feature] `tools/calibrate/src/summaryTrial.ts` with a test: the fallback and links-only versions of 10 Stories beside the Haiku one (FR-022d).
- [ ] T126 Orchestrator: guards, `/code-review`, PR 2; after the Admin's yes merge and deploy, and check the next run.

### The private week

- [ ] T127 [US8] Orchestrator, after the Admin's yes: set `publish.bar` to 1 with `publish.live` 0. Check after one run that nothing was Published.
- [ ] T128 [US8] [feature] `tools/calibrate/src/review.ts` with a test: export selected Stories for review without scores, collect both models' answers, and report SC-007b, SC-008a and where they disagree. Another company's model gets only the Headline, summary and public link.
- [ ] T129 [US8] Orchestrator: sort 50 real and 50 fake repos, none used before, by looking at GitHub only, then compare with the Safety check (SC-007c).
- [ ] T130 [US8] Orchestrator, after 7 days and the Admin's yes to the cost: run the reviews and write the results to research R17. If a target fails, fix it and repeat the days it affects.
- [ ] T131 [US8] Orchestrator: show the Admin one real day's list. After a yes, and once the web feed is ready, set `publish.live` to 1.

**Order**: T101 and T102 first. T103, T105, T107 and T108 are independent. T109 and T110 need T107. T111 and T112 need T101 and T106. T113 needs T104 and T107 to T112. T114 needs T104 and T101. PR 2 starts after T118; T121 to T123 need T119 and T120. T128 can be built at any time.

**Checkpoint**: a week of selected Stories with summaries exists in production, reviewed, and nothing is Published.

---

## Dependencies & execution order

- **Setup (T001–T006)**: no dependencies. Do T001 first; T003–T006 can then run in parallel.
- **Foundational (T007–T019)**: after Setup. **Blocks all stories.** T009→T010, T011→T012, T014→T015 and T017→T018 are red→green pairs.
- **US1 (Phase 3)**: after Foundational. The MVP.
- **US2 (Phase 4)**: needs US1's stored Items (T033) for its stages. Its domain tasks (T037–T042) can start right after Foundational.
- **US3 (Phase 5)**: needs US2 (`advance` and the embeddings). Its domain tests T047, T049 and T051 can start after Foundational.
- **US4 (Phase 6)**: needs US3 (`publish`, `summaryNeeds`).
- **US5 (Phase 7)**: needs US4 (the summarize stage and the Haiku budget path). It also touches the US1 fetch and US2 embed stages.
- **US6 (Phase 8)**: needs US3 (`advance` scoring). It is independent of US4 and US5, so it can run in parallel with them.
- **US7 (Phase 9)**: needs only Foundational and US1's `run_sources`, so it can run in parallel with US2–US6 after US1.
- **Polish (Phase 10)**: after all stories. T078 can start after US3.
- **Haiku Relevance check (Phase 11)**: after everything above; its own order is listed in the phase.
- **Finds first (Phase 12)**: after Phase 11; its own order is listed in the phase.

```
Setup → Foundational → US1 ─┬→ US2 → US3 ─┬→ US4 → US5
                            │             └→ US6
                            └→ US7
                                   (all) → Polish
```

## Parallel examples

- **After Foundational, all domain tests at once:** T037, T039, T047, T049, T051, T056, T059, T061, T069, T073 are separate files with no dependencies.
- **US1, all six adapter test pairs in parallel:** T021/T022, T023/T024, T025/T026, T027/T028, T029/T030, T031/T032. Then T033 → T035 → T036.
- **US3:** T047, T049 and T051 in parallel, then T048, T050 and T052, then T053 → T054 → T055.
- **Across stories:** US6 (T069–T072) and US7 (T073–T077) in parallel with US4 and US5.

## Implementation strategy

1. **MVP = US1.** Setup, Foundational and US1, then deploy with `publish.bar=99`, so real recorded history builds up while the rest is built. Calibration needs it anyway.
2. **The ranked feed** comes from US2 and US3, giving Published Stories (no summaries yet; Feature 2 can show Headlines only after US4).
3. **US4 and US5:** summaries, then hard budget safety. Do this before lowering `publish.bar` in production.
4. **US6 and US7:** lifecycle and alerting, in parallel with step 3.
5. **Calibrate (T078–T079), then launch (T082).**

**Lane totals:**
- `[risky]`: 41
- `[feature]`: 41
- `[mechanical]`: 14
- Orchestrator: 4
- `[ui]`: 0

Route each lane through its delegate per `docs/PLAYBOOK.md` step 8.
