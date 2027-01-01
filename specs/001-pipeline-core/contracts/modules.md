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
        └─ publication    (Published + what summary is needed)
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
  publish: readonly string[];              // Pinned Stories newly Published
  candidates: readonly { storyId: string; hot: number; relevant: boolean }[];  // need a Relevance check decision, hottest first
  summaryNeeds: readonly { storyId: string; need: 'first' | 'rewrite' | 'upgrade' }[];
}
```

**Invariants**
- Deterministic: same input, `cfg` and `now` give the same result. Arrivals are processed in a stable order (`firstSeenAt`, then `id`). New Story ids come from the anchor Item id, so a repeated run produces the same ids.
- Arrivals assigned earlier in the call are candidates for later arrivals in the same call (same-run matching).
- Never merges Stories, never un-publishes, never publishes a hidden Story.
- Precedence: Hide > Pin > Relevance check > bar [FR-018b].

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

## relevanceVerdict

```ts
interface StoredVerdict { score?: number; scoreVersion?: string; version?: string; stale: boolean; failures: number }
type Reply = { kind: 'score'; score: number } | { kind: 'unusable' } | { kind: 'no_answer' } | { kind: 'cap' };
type RelevanceDecision = { kind: 'ask' } | { kind: 'hold' } | { kind: 'decided'; pass: boolean; by: 'haiku' | 'free' };
function decideFromStored(v: StoredVerdict, currentVersion: string, freeRelevant: boolean, cfg: Config): RelevanceDecision;
function decideFromReply(reply: Reply, v: StoredVerdict, currentVersion: string, freeRelevant: boolean, cfg: Config): { decision: RelevanceDecision; next: StoredVerdict };
```

- A stored score for the current version decides, unless it fails and the verdict is stale. Then: ask.
- 2 unusable answers for the current version: the free check decides, until an Item joins or the version changes.
- The free check never overturns a stored score below the pass mark, whatever its version: the Story is held [FR-018h].
- A new version asks again and resets the failure count. The old score is kept until Haiku gives a new one.
- `cap` and `no_answer` leave the stored verdict as it was.

```ts
function buildRelevancePrompt(items: readonly RelevanceItem[]): { system: string; user: string } | undefined;  // founding Item + 4 newest; undefined when no Item has text left
function parseRelevanceAnswer(raw: unknown): number | undefined;                                    // integer 0–100
const RELEVANCE_PROMPT_VERSION: string;
```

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
function decidePublication(s: PublicationInput, cfg: Config): { publishNow: boolean; summaryNeed?: 'first' | 'rewrite' | 'upgrade' };
interface PublicationInput {
  published: boolean; pinned: boolean; hidden: boolean; relevant: boolean; hot: number; active: boolean;
  summaryMode: 'none' | 'haiku' | 'fallback' | 'links_only';
  sourcesAtSummary: readonly string[]; sourcesNow: readonly string[];  // publisher-deduped
}
```

- `rewrite` when at least 2 of `sourcesNow` are not in `sourcesAtSummary`.
- `upgrade` when the mode is `fallback` and the Story is still active. The budget module decides whether Haiku can actually be used.
- `first` again when the mode is `links_only` and the Story is still active: it has no summary yet, so Haiku or the fallback may write one. After `SUMMARY_FAILURES_BEFORE_FALLBACK` invalid Haiku outputs, the next attempt goes straight down the fallback chain (US4 scenario 6).

## budget

```ts
function decide(ledger: Ledger, request: { service: 'haiku' | 'x' | 'workers_ai'; estimate: number; purpose?: 'embed' | 'summary' }, cfg: Config, now: Ms):
  { allow: boolean; capReachedNow: boolean };
function chooseSummarizer(ledger: Ledger, estimateUsd: number, fallbackAllowed: boolean, cfg: Config, now: Ms):
  'haiku' | 'fallback' | 'links_only';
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
interface Summarizer { readonly mode: 'haiku' | 'fallback'; summarize(input: SummaryInput): Promise<{ raw: unknown; costUsd: number }> }
function validateSummary(raw: unknown, input: SummaryInput): { ok: true; summary: Summary } | { ok: false; reason: string };  // pure
function buildPrompt(input: SummaryInput): { system: string; user: string };                                     // pure, src/domain/summaryPrompt.ts
function linksOnly(input: SummaryInput): Summary;                                                       // pure
```
- Adapters: Haiku via AI Gateway, and Workers AI gemma. `links_only` is a pure function, not an adapter.
- `SummaryInput` holds only titles, excerpts, README or model-card heads and top comments [FR-024].
- The output must match `summary.schema.json`.
- `validateSummary` also rejects any run of 8 or more consecutive words copied verbatim from the input (FR-024, SC-008), and drops key names that aren't in the input (FR-022).

```ts
interface RelevanceJudge { judge(prompt: { system: string; user: string }): Promise<{ reply: Reply; costUsd?: number }> }
```
Adapter: Haiku via AI Gateway, sharing its request and cost code with the summarizer. One HTTP attempt per reservation.

```ts
interface Alerter { send(alert: Alert): Promise<void> }
```
Adapters: Discord webhook (`#lexer-alerts`) and an in-memory capture for tests. The orchestrator sends all unsent alerts of a run in one `send` call [FR-035b]. Message formats are in `alerts.md`.

## Deletion test

- **storyEngine:** delete it and the order of matching, then relevance, lifetime, scoring, publication and summary needs, plus the same-run overlay, would reappear inside the orchestrator, where it can't be tested without D1. It earns its keep.
- **budget and health:** each is small, but deleting either would scatter cap and streak rules across the orchestrator and the adapters. Keep both.
- **Sources:** there is no generic "SourceRegistry" module. A plain array of adapters is enough.
