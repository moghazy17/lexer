# Module interfaces: Pipeline core

Design from `/codebase-design`, using the hot-score and clustering-store debates (`.claude/debate-logs/`). "Interface" means everything a caller must know, not just the type.

## Shape

```
pipeline Worker (scheduled)
└─ runPipeline(env)                  orchestrator: lock, stages, persistence, ports
   ├─ ports (true external, ≥2 adapters each)
   │   Source ×6 kinds · Embedder · Summarizer ×3 · Alerter
   ├─ store (D1; tested against local D1, no port)
   └─ storyEngine.advance(...)       deep, pure: one call per run
        ├─ matching       (Item → Story)
        ├─ relevance      (Relevance check)
        ├─ hotScore       (baselines + Hot score)
        ├─ lifetime       (Bump + 7-day closure)
        └─ publication    (summary needs for Published Stories)
   budget.decide(...)                pure: which summarizer, whether X may run
   health.next(...)                  pure: Source failure streaks + stalled-pipeline watchdog
```

Every pure module takes data plus a frozen `Config` and `now`, and returns decisions. None touches D1, the network, an LLM or the clock (Constitution II). Pure modules are dependency category 1 (in-process); D1 is category 2 (local stand-in); Sources, Workers AI, Haiku and Discord are category 4 (injected ports).

## Shared types

```ts
type Ms = number;                       // epoch milliseconds
type SourceId = string;                 // 'hn' | 'x' | 'rss:openai' ...
type NormKey = string;                  // 'hn' | 'github' | 'x:<handle>' ...
type Vector = Float32Array;             // 1024, L2-normalized
type Topic = 'Models' | 'Tools' | 'Repos' | 'Security' | 'Industry';

interface Config { /* frozen snapshot of `settings`; see data-model.md */ readonly version: string }

interface ItemFacts {
  id: string; sourceId: SourceId; sourceKind: string; publisher?: string; normKey: NormKey;
  canonicalUrl?: string; repo?: string; hfModel?: string;
  publishedAt?: Ms; firstSeenAt: Ms; backfill: boolean;
  vector: Vector;
  observations: readonly { at: Ms; activity: number }[]; // oldest first
  removed: boolean;                 // deleted at the Source: never contributes [FR-007b]
  contributingSourceFailed?: boolean; // set per Story by the engine input: blocks closure this run [FR-028]
}
```

`sourceId` is the Source row id; `sourceKind` comes from `sources.kind`. Source-specific behavior uses the kind, while identity, failure tracking and distinct-Source scoring use the row id.

## storyEngine (deep)

```ts
function advance(input: EngineInput, cfg: Config, now: Ms): EngineResult;

interface EngineInput {
  arrivals: readonly ItemFacts[];          // new Items this run, any order
  stories: readonly StoryState[];          // active Stories + closed ones still linkable
  baselineSamples: readonly VelocitySample[];
  references: ReferenceSet;                // Relevance check examples
}
interface EngineResult {
  assignments: readonly { itemId: string; storyId: string; via: 'identity' | 'similarity' | 'new' }[];
  newStories: readonly { id: string; anchorItemId: string; previousStoryId?: string }[];
  bumps: readonly { storyId: string; reason: 'new_item' | 'activity' }[];
  closures: readonly string[];
  baselines: readonly Baseline[];
  scores: readonly { storyId: string; hot: number; breakdown: Record<SourceId, number>; relevant: boolean }[];
  candidates: readonly { storyId: string; hot: number }[];  // hottest first
  summaryNeeds: readonly { storyId: string; need: 'first' | 'rewrite' | 'upgrade' }[];
}
```

**Invariants**
- Deterministic: same input, `cfg` and `now` give the same result. Arrivals are processed in a stable order (`firstSeenAt`, then `id`). New Story ids come from the anchor Item id, so a repeated run produces the same ids.
- Arrivals assigned earlier in the call are candidates for later arrivals in the same call (same-run matching).
- Matching records active, visible, unpublished candidates. A Story qualifies if it was created or gained an Item in the last 72 hours, meets the Big news bar, is Pinned, or still needs a repeat Safety check.
- Previously selected Stories return only if Pinned and Lexer is live.

**Errors**: throws only on invalid input (vector of wrong dimension or model version, observations out of order). It never throws for a domain outcome.

Most acceptance tests run through `advance`, because the spec's scenarios are run-shaped ("Given state, When a run, Then …"). Each sub-module below also has its own interface, because Constitution II names each one. Its tests cover the rules only that module owns.

## matching

```ts
function decideMatch(item: ItemFacts, candidates: CandidatePool, cfg: Config): MatchDecision;

interface CandidatePool {                  // built by storyEngine; mutable only inside it
  byKey(kind: 'url' | 'repo' | 'model', key: string): StoryRef | undefined;  // active Stories only
  recent(windowStart: Ms): Iterable<{ storyId: string; itemId: string; vector: Vector; anchor: Vector }>;
  closedFor(kind: 'url' | 'repo' | 'model', key: string): StoryRef | undefined;
}
type MatchDecision =
  | { kind: 'join'; storyId: string; via: 'identity' | 'similarity'; similarity?: number }
  | { kind: 'new'; previousStoryId?: string };
```

Rules, in order:
1. Identity: canonical URL, then repo, then HF model, against **active** Stories.
2. Similarity: Stories with an Item in `[now−72h, now]`. Join when `max sim ≥ match.t_match` **and** `sim(anchor) ≥ match.t_anchor`. The best `max sim` wins; ties go to the smaller Story id.
3. Otherwise `new`, with `previousStoryId` set if a closed Story matches by identity or by similarity.

## relevance

```ts
function checkRelevance(items: readonly { relPos: number; relNeg: number }[], cfg: Config): { relevant: boolean; score: number };
function referenceSimilarity(vector: Vector, refs: ReferenceSet): { relPos: number; relNeg: number };
```

`score = mean over the Story's Items of (relPos − relNeg)`; the Story is relevant when `score ≥ relevance.threshold`. Mean, not max, so one tangential Item can't make a Story relevant. Per-Item values are cached in `item_embeddings` keyed by `relevance.version`. This is the free check [FR-018i].

## Relevance check

```ts
type RelevanceAnswer = { kind: 'find' | 'news' | 'neither'; score: number; unsafe: boolean };
function buildRelevancePrompt(items: readonly RelevanceItem[], document?: string): { system: string; user: string } | undefined;
function parseRelevanceAnswer(raw: unknown): RelevanceAnswer | undefined;
function decideFromStored(verdict: StoredVerdict, currentVersion: string): RelevanceDecision;
function decideFromReply(reply: Reply, verdict: StoredVerdict, currentVersion: string): StoredVerdict;
```

The prompt uses the founding Item and up to four newer Items with text. The README or model card head is limited to 1,500 characters. Two unusable answers for the same version count as neither, with score 0. A newer Item prompts a fresh check for neither or an unsafe answer. Timeouts, missing keys, and the cap hold the Story for another run. Calibration still computes the free check.

## Safety check and selection

Scoring checks every distinct repo from the Story's remaining Items. One unavailable repo holds the Story. A failed signs check is retried daily while the active Story is less than seven days old. The Story can be selected in the run it passes, even outside the Find window. Haiku's unsafe flag alone does not trigger another repo check.

`selectStories` applies the 72-hour window to Finds. Big news must meet the Hot score bar and importance mark. Daily limits use the reason recorded when the Story was selected. A Pin skips the Relevance check and still needs to pass safety.

Scoring writes `selected_at` and `selected_as`. A previously selected Pin gets a fresh time when selected at launch. When Lexer is live, a Story without a usable Headline leaves its place to the next eligible Story. The transaction rechecks Hide, the live switch and the Headline.

Maintenance checks all repos from the remaining Items of Published, visible Stories after 3 and 7 days. It stops retrying at 14 days. A failed check saves the signs, hides the Story and queues a `repo_unsafe` alert in one transaction. An Admin restoration stops later checks. A missing repo or an unavailable answer leaves the Story unchanged for another run.

## hotScore

```ts
function fitBaselines(samples: readonly VelocitySample[], knownKeys: readonly NormKey[], now: Ms, cfg: Config): Baseline[];
function hotScore(items: readonly ItemFacts[], baselines: ReadonlyMap<NormKey, Baseline>, now: Ms, cfg: Config):
  { hot: number; breakdown: Record<SourceId, number> };
```

Bounded additive hybrid (hot-score debate). Velocity is computed from positive activity deltas per hour. For X it is engagement per hour since posting, with a minimum age. Backfill Items count only from later deltas. Each velocity becomes `log1p(velocity)`, compared with a median and floored MAD shrunk toward the key's configured default (`hot.defaults`). Known keys with no samples in the window still get a row equal to the default. The resulting robust z goes through the piecewise-linear map `hot.map_knots`, clamped to `[0, hot.cap]`. Each piece of evidence decays as `exp(−age/τ)`. Take the best Item per Source, then sum across distinct Sources. RSS adds `hot.rss_contribution` once per publisher. The baseline window is `[now−15d, now−24h)`.

Required test properties:
- `r < T`
- `r·e^(−6/τ) + o ≥ T`
- `o < T ≤ e ≤ c`
- No Bump refreshes old evidence.
- Repeated observations add nothing.
- Tracking-only GitHub activity can replace a weaker contribution from a Source whose Item links that repo; it never adds another Source contribution or counts toward summary rewrites. Once Search independently finds the repo, GitHub counts as a Source.

## lifetime

```ts
function advanceLifetime(story: LifetimeState, activity: readonly ActivityEvent[], now: Ms, cfg: Config):
  { lastActivityAt: Ms; bump?: 'new_item' | 'activity'; closed: boolean };
```

At most one Bump per Story per run. A Story closes when `now − lastActivityAt ≥ 7 days`. Pinned Stories close too, because Pin affects only ordering and Published.

## publication

```ts
function publishedSummaryNeed(story: PublicationInput): 'first' | 'rewrite' | 'upgrade' | undefined;
interface PublicationInput {
  published: boolean; hidden: boolean; active: boolean;
  summaryMode: 'none' | 'haiku' | 'fallback' | 'links_only';
  sourcesAtSummary: readonly string[]; sourcesNow: readonly string[];  // publisher-deduped
}
```

- `rewrite` when at least 2 of `sourcesNow` are not in `sourcesAtSummary`.
- `upgrade` when the mode is `fallback` and the Story is still active. The budget module decides whether Haiku can actually be used.
- `first` again when the mode is `links_only` and the Story is still active: it has no summary yet, so Haiku or the fallback may write one. `summaryAttempts` decides which model is asked.

These are the needs of Published Stories. `finishRelevance` adds `held` for a selected Story without a usable Headline while Lexer is live, and `listSummaryNeeds` adds `private` for every selected, unpublished Story without a summary while it is not [FR-022b, FR-022c].

## summaryAttempts

```ts
interface SummaryAttemptState { haikuFailures: number; fallbackFailures: number; failureVersion: string | null; failureSources: readonly SourceId[] }
interface SummaryAttemptContext { sources: readonly SourceId[]; version: string; need: 'summary' | 'private' | 'upgrade' }
function chooseSummaryAttempt(state: SummaryAttemptState, context: SummaryAttemptContext, haiku?: 'available' | 'unavailable'): 'haiku' | 'fallback' | 'stop';
function nextSummaryAttemptState(state: SummaryAttemptState, context: SummaryAttemptContext,
  outcome: 'haiku_unusable' | 'fallback_unusable' | 'haiku_written' | 'fallback_written'): SummaryAttemptState;
```

- Two unusable answers from Haiku lead to the fallback, and two from the fallback to `stop`. `private` and `upgrade` never use the fallback [FR-025a].
- The counts start again when 2 or more Sources have joined since the first counted failure, or when `version` changes.
- Errors, timeouts and caps are not outcomes, so they change no count [FR-025b].

## budget

```ts
function decide(ledger: Ledger, request: { service: 'haiku' | 'x' | 'workers_ai'; estimate: number; purpose?: 'embed' | 'summary' }, cfg: Config, now: Ms):
  { allow: boolean; capReachedNow: boolean };
```

Haiku and X are capped per calendar month (UTC); Workers AI per UTC day, in Neurons. Workers AI fallback summaries stop at 80% of the daily allowance and embeddings at 95% [FR-031a]. A call is allowed only if `spent + estimate ≤ cap` [FR-029, FR-031]. D1 checks and records paid estimates in the same write before sending the request. One X reservation covers an account's lookup and post read. Each correction replaces the known portion with actual cost, including zero for confirmed free requests, and keeps estimates for unknown outcomes. Paid requests use one HTTP attempt per reservation. `capReachedNow` drives the monthly cap alert [FR-033].

## health

```ts
function nextSourceHealth(h: SourceHealth, outcome: { ok: true } | { ok: false; error: string } | { skipped: 'cap' | 'disabled' }, cfg: Config, now: Ms, knownSecrets: readonly string[]):
  { health: SourceHealth; alert?: Alert };
function pipelineStallCheck(lastCompletedAt: Ms | undefined, stalledOpen: boolean, now: Ms, lastStallAlertAt?: Ms): { alert?: Alert };
function runFailedAlert(runId: string, stage: string, error: string, now: Ms, knownSecrets: readonly string[]): Alert;
function paidSourceEmptyAlert(input: { sourceId: SourceId; sourceName: string; spentUsd: number; newItems: number; skipped: boolean; runId: string; now: Ms }): Alert | undefined;
```

- Alert on exactly the 3rd consecutive failure; recovery notice on the first success after an alert. `skipped` leaves the streak unchanged [FR-034].
- The error is cut to 300 characters and passed through `redactSecrets` before it is stored or alerted [FR-035, FR-039].
- `pipelineStallCheck` alerts when `now − lastCompletedAt ≥ 9h`, and again when a stall alert is already open and `now − lastStallAlertAt ≥ 9h`. It runs on its own hourly cron schedule, which does not depend on a run completing.
- `relevanceCheckAlert` opens after 3 runs in a row that asked Haiku and got no answer, and closes on the first answer. Runs that asked nothing are skipped [FR-018j].
- `runFailedAlert` names the run, stage and redacted error capped at 300 characters.
- `paidSourceEmptyAlert` fires only when a paid Source spent money, was not skipped, and stored 0 new Items.

## Ports

```ts
interface Source {
  readonly id: SourceId;
  fetch(ctx: { now: Ms; known: (key: string) => boolean; recheck: readonly string[]; trackedRepos: readonly string[]; http: Http }): Promise<FetchResult>;
}
interface FetchResult {
  items: readonly RawItem[];             // new or re-seen Items (re-seen → only an observation is stored)
  observations: readonly { sourceKey: string; activity: number; raw: unknown }[];
  removals: readonly string[];
  githubRepos?: readonly string[];
  malformed: number; validRecords?: number; skippedCap?: boolean; state?: unknown;
  xAccountErrors?: readonly { handle: string; message: string; unexpectedResponse?: true }[];
  hasEmptyRead?: boolean;                // X read a valid empty response and did not hit the unknown-charge limit
  starSnapshots?: readonly { repo: string; stars: number }[];  // GitHub only
  costUsd?: number;                      // X only: confirmed cost of account lookups and posts read
}
```

Adapters: `hn`, `hfModels`, `hfPapers`, `rss` (one instance per feed row), `x`, `github`.
- `Http` is an injected `fetch` that sets Lexer's User-Agent and applies per-host rate limits.
- Tests replay recorded responses through a fake `Http`.
- A thrown error or a `FetchResult` with errors and no valid records means the Source failed. X also counts a valid empty account read as success unless it stops at the unknown-charge limit. X records unread account handles and diagnostics on successful runs too. An `unexpectedResponse` already counts toward `malformed`.

```ts
interface Embedder { readonly version: string; readonly recipe: string; embed(items: readonly EmbedItem[]): Promise<EmbedResult> }
interface EmbedItem { readonly id: string; readonly title: string; readonly excerpt?: string }
interface EmbedResult { readonly embeddings: readonly { itemId: string; vector: Vector }[]; readonly failures: readonly { itemId: string; error: string }[]; readonly neurons: number; readonly neuronsEstimated: boolean }
```
Adapters: Workers AI bge-m3 (batched), and a deterministic test fake that hashes the text into a vector, or uses fixture vectors.

```ts
type SummaryKind = 'find' | 'other';
interface SummaryCorrection { previousText: string; instruction: string }
interface Summarizer { readonly mode: 'haiku' | 'fallback'; summarize(input: SummaryInput, kind: SummaryKind, correction?: SummaryCorrection): Promise<SummarizeResult> }
interface SummarizeResult { raw: unknown; text?: string; invalidJson?: boolean; unusable?: string; costUsd?: number; neurons?: number; neuronsEstimated?: boolean }
function validateSummary(raw: unknown, input: SummaryInput, kind: SummaryKind): { ok: true; summary: Summary } | { ok: false; code: SummaryFailureCode; reason: string };  // pure
function buildPrompt(input: SummaryInput, kind: SummaryKind): { system: string; user: string };  // pure, src/domain/summaryPrompt.ts
function buildSummaryCorrection(failure: SummaryFailure): string;                                // pure, same file
function linksOnly(input: SummaryInput, items: readonly HeadlineItem[]): Summary | undefined;    // pure; undefined when no title qualifies
```
- Adapters: Haiku via AI Gateway, and Workers AI gemma. `links_only` is a pure function, not an adapter.
- `SummaryInput` holds only titles, excerpts, README or model-card heads and top comments [FR-024].
- The output must match `summary.schema.json`.
- `validateSummary` also rejects a run shared with one input text that holds 8 or more words, not counting names, version numbers and commands (FR-024, FR-025c, SC-008), and drops key names that aren't in the input (FR-022).
- `unusable` names a refused, cut-off or empty answer. It costs money and counts toward the retry cap. A `ModelError` means no answer and doesn't.
- `SUMMARY_REQUEST_VERSION` is a fingerprint of both prompts and every correction text.
- A correction continues the same conversation: Haiku's previous answer, then the instruction. Only Haiku gets one.

```ts
interface RelevanceJudge { judge(prompt: { system: string; user: string }): Promise<{ reply: Reply; costUsd?: number }> }
```
Adapter: Haiku via AI Gateway, sharing its request and cost code with the summarizer. One HTTP attempt per reservation.

```ts
interface Alerter { send(alerts: readonly AlertMessage[]): Promise<void> }
```
Adapters: Discord webhook (`#lexer-alerts`) and an in-memory capture for tests. The orchestrator sends all unsent alerts of a run in one `send` call [FR-035b]. Message formats are in `alerts.md`.

## Deletion test

- **storyEngine:** delete it and the order of matching, then lifetime, Hot scoring and candidate listing, plus the same-run overlay, would reappear inside the orchestrator, where it can't be tested without D1. It earns its keep.
- **budget and health:** each is small, but deleting either would scatter cap and streak rules across the orchestrator and the adapters. Keep both.
- **Sources:** there is no generic "SourceRegistry" module. A plain array of adapters is enough.
