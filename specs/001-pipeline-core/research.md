# Research: Pipeline core

Phase 0 decisions. Sourced platform and API facts (with citations, retrieved 2026-10-25) are in [research-sources.md](research-sources.md). The full debates are in `.claude/debate-logs/hot-score.md` and `.claude/debate-logs/clustering-store.md`.

## R1. One cron invocation runs the whole pipeline

- **Decision**: one `scheduled` handler on `0 */3 * * *` runs every stage in order: fetch, persist, embed, engine, persist, summarize, alerts. It uses no Queues.
- **Rationale**: a cron on a ≥1h interval gets 15 min CPU and 15 min wall time, 10k subrequests and 128 MB. The 6-concurrent-connection limit is the bottleneck: ~500 HN item reads take ~10–20 s. Everything fits with headroom. Source isolation comes from catching errors per Source inside the fetch stage (FR-009), not from Queues.
- **Alternatives**: a Queue per Source or per stage. It adds isolation we don't need and a consumer to run. The constitution reserves Queues for Channel fan-out (Feature 3+).

## R2. Run lock, repeat safety, resume

- **Decision**:
  - Lock and id: the run id is the scheduled slot (`YYYY-MM-DDTHH`). A run takes a lease in `runs` (`lease_until = now + 20 min`) and refuses to start while another run holds an unexpired lease (FR-038).
  - Stages: each stage commits its writes in `db.batch()` and records `runs.stage`. A repeated slot resumes after the last committed stage.
  - Idempotent writes: inserts use `INSERT … ON CONFLICT DO NOTHING` on natural keys (`items(source_id, source_key)`, `observations(item_id, run_id)`, `bumps(story_id, run_id)`, `alerts` open row), and new Story ids derive from the anchor Item id. Together these make repeats safe (FR-037).
- **Rationale**: D1 has no long transactions, and a Worker allows 1,000 queries per invocation. Batching keeps a run to roughly 50–150 queries (research-sources §1).
- **Alternatives**: a Durable Object lock. Stronger, but it adds a primitive for a once-every-3h job.

## R3. Hot score formula

- **Decision**: the bounded additive hybrid from the hot-score options challenge.
  - Velocity: positive activity deltas per hour. X uses engagement per hour since posting.
  - Normalization: `log1p` against a median and floored MAD per normalization key, using the window `[now−15d, now−24h)`, each run shrunk toward the key's configured default (`hot.defaults`) rather than the previous run's baseline so changes to `hot.defaults` take effect immediately and shrinkage does not compound. Known keys with no samples in the window still get a row equal to the default.
  - Map and decay: the result goes through a piecewise map into `[0, cap]` and decays per piece of evidence by `exp(−age/τ)`.
  - Combine: take the best Item per Source, then sum across distinct Sources. RSS adds a one-time contribution per publisher.
  - Starting values (calibrated later, not fixed): `T = 1.0`, `r = 0.90`, `c = 1.50`, `τ = 24h`, map knots `(0,0) (2,.35) (5,1.40) (6,1.50)`.
- **Rationale**:
  - Mixed scales are handled through each Source's own baseline.
  - It's bounded, so outliers can't run away.
  - Each added Source must earn its share, so there's no multiplier that double-rewards weak corroboration.
  - The spec's rules become inequalities that tests can check: `r < T`, `r·e^(−6/τ) + o ≥ T`, `o < T ≤ e ≤ c`.
  - Excluding the last 24h from the baseline stops a big news day from normalizing itself away.
- **Alternatives**:
  - Robust z × log(Source count): double-rewards weak corroboration.
  - Percentile with noisy-OR: loses magnitude and saturates.
  - HN gravity: mixes total points with velocity.
  - Rank fusion: relative per run, so quiet days still Publish.

## R4. Matching and embedding storage

- **Decision** (ADR-0007): bge-m3 vectors stored in D1 and compared exactly in the Worker.
  - Rule: exact identity (URL, then repo, then model) against active Stories. Otherwise join when `max sim to the Story's Items in the 72h window ≥ T_match` **and** `sim to the anchor Item ≥ T_anchor`. Otherwise start a new Story.
  - Same run: the current run's Items match each other through an in-memory pool.
  - Embedded text: `title + "\n" + excerpt[0:500]`, tagged with model and recipe versions.
- **Rationale**:
  - ~7,200 vectors × 4 KiB ≈ 29 MB, within 128 MB as one `Float32Array`.
  - ~2.2 G multiply-adds take seconds.
  - Rows read ~1.7M/month, against 25B included.
  - The anchor rule limits chain drift.
- **Alternatives**: Vectorize (eventually consistent, a second store); stored per-Story averages (they drift).
- **Follow-up task**: benchmark CPU and memory on 7,200 synthetic vectors before launch.

**Benchmark (2026-10-25)**: `apps/pipeline/test/bench/engine.bench.ts` runs `advance` with 300 arrivals against 7,200 seeded random, L2-normalized 1024-dimensional Float32 vectors within 72h, spread across 2,000 active Stories of 1–10 Items, with each anchor sharing its founding Item's vector (seed `0x20261025`, seeded Config). One measured call used 3.970 s CPU (`process.cpuUsage`, user + system) and 3.971 s wall time; three subsequent benchmark samples averaged 4.874 s wall time. `process.memoryUsage()` before input construction, after construction, and after that call reported heapUsed/RSS of 11.97/68.59, 28.08/132.87, and 27.78/149.65 MiB respectively; sampled peaks were 28.08 MiB heap and 149.65 MiB RSS, not an allocation-level peak. These are Node v24.13.0 on a Windows dev laptop, not workerd; RSS includes Node/Vitest overhead and does not establish compliance with the Worker's 128 MB limit. CPU was below 10 s, so no int8-cosine follow-up was triggered. Vitest 5.0.5 names the generated project `domain (bench)`: the requested `npx vitest bench --run --project domain` found no project; measurements used `npx vitest bench --run --project 'domain*' --reporter verbose --silent=false --disableConsoleIntercept` from `apps/pipeline`.

## R5. Relevance check

- **Decision**: per-Item `relPos`/`relNeg` = max cosine to the positive and negative reference vectors (~40 short texts in `relevance_references`), cached. The Story score is the mean of `relPos − relNeg` over its Items, and it passes when the score ≥ `relevance.threshold`.
- **Rationale**: free, because it reuses the embeddings. Using the mean means one tangential Item can't carry the Story. The labelled set includes boundary pairs, such as AI regulation versus unrelated politics that mentions an AI company.
- **Alternatives**: a Haiku check for borderline cases (the upgrade path); see the off-topic options challenge.
- **Update (2026-12-27)**: no longer the deciding check. See R14 and ADR-0011.

## R6. Summaries and budget enforcement

- **Decision**:
  - Haiku: `claude-haiku-5-5` through AI Gateway (`…/anthropic/v1/messages`), with structured output (`output_config.format: json_schema`) and low effort.
  - Budget: D1 checks `spent + estimate ≤ $3` and records the estimate before sending each call. Known `usage` replaces the estimate at the published token rates. Confirmed free failures release the estimate and unknown billing outcomes keep it. A gateway spend-limit rule set slightly above $3 is only a backstop.
  - Fallback: `@cf/google/gemma-4-26b-a4b-it` (Workers AI, free tier), then links-only.
  - Limits: at most 40 summary calls per run; anything left over goes in the next run.
- **Rationale**:
  - The gateway's spend limit is a best-effort estimate and eventually consistent, so it can overshoot.
  - Expected Haiku spend is about $0.42/month, far below the cap. The cap guards against bugs and loops.
  - Gemma isn't guaranteed to follow a JSON schema, so `validateSummary` gates every output.
  - The schema sent to Haiku has `minLength`/`maxLength`/`maxItems` stripped, because the API rejects them; validation enforces them instead.
- **Alternatives**: relying on the gateway cap alone (it can overshoot); Batch API at 50% off (adds latency and complexity for cents).

## R7. X reading within $5/month

- **Decision**:
  - Setup: resolve Watchlist handles to user ids once ($0.01 each) and store them.
  - Polling: each run polls `GET /2/users/{id}/tweets` with `since_id`, `exclude=replies,retweets` and `max_results=5`, after D1 reserves up to five post reads plus a lookup when needed. X reconciles the account once, using $0.005 per post returned and $0.01 for a returned user lookup. Unknown outcomes keep the corresponding estimates.
  - Cap: before each account read, the read is refused if `spent + 5 × $0.005` (the most one read can return) would exceed the cap. From then on X is skipped for the rest of the month (FR-031).
  - Console: the Developer Console spending limit is set to $5 as the hard cap.
- **Rationale**: about 1,000 post reads a month, roughly 33 a day. Charging is per post returned, so the ledger releases the post reserve when a readable response confirms zero posts. X Items are read once (spec Q3).
- **Alternatives**: polling X every other run, if real spend runs above ~$0.17/day. That would be a settings change (`x.every_n_runs`), not code.

## R8. Source adapters

| Source | Endpoint | Activity | Notes |
|---|---|---|---|
| Hacker News | `/v0/topstories.json` then `/v0/item/{id}.json` (concurrency 6) | `score + 2×descendants` | Store at ≥ 20 points (FR-002a). Skip `type ≠ story` and dead or deleted Items. No rate limit. |
| HF model cards | `https://huggingface.co/{model}/resolve/main/README.md` (head ≤ 1,500 chars) | n/a | The Hub's documented file download endpoint, not an HTML page, so it falls under FR-003's "official API". Used only for summary input. |
| HF trending models | `/api/models?sort=trendingScore&limit=50&expand[]=likes&expand[]=createdAt` | likes | Not in HF's OpenAPI spec, so a contract test pins its shape. HF token sent. |
| HF daily papers | `/api/daily_papers?date=YYYY-MM-DD&limit=100` (today and yesterday) | `paper.upvotes` | `githubRepo` feeds repo tracking. |
| Lab and vendor RSS | each `sources.url` (RSS or Atom) | none (RSS contribution) | `ETag`/`If-Modified-Since`. Excerpt = description, tags stripped, ≤ 1,000 chars. |
| X Watchlist | see R7 | `like_count + 2×retweet_count` | `tweet.fields=created_at,public_metrics,entities`. Checked against a live response 2026-12-25: it returns `retweet_count`, although the API schema says `repost_count`; the adapter accepts both. |
| GitHub | `/search/repositories?q=created:>D-7&sort=stars&per_page=100` (≤ 3 pages), then `/repos/{o}/{r}` for repos linked by other Items | stars | Search results already include `stargazers_count`, so no per-repo call is needed for them. Tracked repos capped at 300/run. PAT, `User-Agent`, API version header. |

All adapters share one `Http` that sets `User-Agent: LexerBot/1.0 (+https://lexer.news/about)`, applies per-host concurrency and backoff, and times out after 20 s (Constitution VI).

## R9. Canonical URL

- **Decision**:
  - Normalize: lowercase scheme and host; drop `www.`, the fragment, `utm_*`, `ref`, `ref_src`, `fbclid`, `gclid`, `si` and a trailing slash; sort the query.
  - Identity: map `github.com/{o}/{r}/…` to repo `o/r` and `huggingface.co/{org}/{model}` to model `org/model`.
  - Excluded: `arxiv.org/abs|pdf/{id}vN` normalizes to its abs id without version, and is matched by URL only.
- **Rationale**: gives FR-010 a deterministic rule that tests can pin as a table.

## R10. Storage growth

- **Decision**: keep Items, observations and Stories. Delete `item_embeddings` rows for Stories closed more than 30 days ago. Store observations only when activity changed (plus the first one).
- **Rationale**: vectors take about 3.5 GiB/year, against D1's 10 GB limit. Everything else is small.

## R11. Watchdog

- **Decision**: a second cron, `17 * * * *`, on the same `pipeline` Worker runs only `watchdog` (FR-035a).
- **Rationale**: it doesn't depend on a run completing: a crashed or stuck run still trips it. It doesn't cover a broken deploy or the Worker being removed. That's accepted for v1; Feature 2's `web` Worker can host a second watchdog later.
- **Alternatives**: an external uptime pinger, which would be another vendor.

## R12. Calibration (in place of a prototype now)

- **Decision**: no `/prototype` during planning. Tasks include a `tools/calibrate` script, which replays recorded runs and a labelled set of 100+ Items with boundary pairs, to set `T_match`, `T_anchor`, `relevance.threshold`, the map knots and `T` against SC-003, SC-007a and SC-009.
- **Rationale**: every threshold is a setting, so the design doesn't depend on the numbers. Calibrating needs real recorded data, which the first deployed runs produce anyway.

## R13. Deletions and Source terms

- **Decision**:
  - HN: Items in active Stories are re-read every run, so `deleted`/`dead` is seen within one run and the text is cleared (FR-007b).
  - X: posts are read once, so Lexer doesn't detect deletions by polling. Their text is cleared 30 days after the Story closes, and an Admin report clears it at once.
  - Other Sources: removal is detected when a re-check returns 404 or 410.
- **Rationale**: honours deletions without paying to re-read X posts.
- **Terms check (2026-10-27)**: the X Developer Agreement (last updated 2026-04-27, §IV.B) requires deleting or modifying X Content within 24 hours of a written request from X or the post's author; `npm run clear-item` covers this. The X Developer Policy also asks that stored X Content be kept up to date with X and that deletions on X be mirrored as soon as reasonably possible. Read-once storage does not detect deletions on X. The Compliance Firehose that would detect them is an Enterprise product.
- **Accepted risk**: the Admin chose to keep read-once storage and the 30-day clearing, and to delete on request within 24 hours. If X raises it, the fallbacks are clearing X text once the Story is summarized, or batch-checking X posts before publishing.

## R14. Haiku Relevance check (2026-12-27)

- **Decision**: `claude-haiku-5-5` returns one score from 0 to 100 per Story as structured output, with thinking off and `effort: low`. A pass mark of 50 (`relevance.pass_mark`) turns the score into a verdict.
- **Evidence**: 316 labelled Items (176 on-topic, 140 off-topic), second prompt, all labels already seen:

  | Rule | Off-topic rejected | On-topic lost |
  |---|---|---|
  | Free check alone, threshold 0 | 40.0% | 2.8% |
  | Haiku ≥ 30 | 72.9% | 1.7% |
  | Haiku ≥ 40 | 82.9% | 7.4% |
  | Haiku ≥ 50 | 86.4% | 8.0% |
  | Haiku ≥ 50 and free check ≥ 0 | 88.6% | 10.2% |

- **Rationale**: a stored score lets the pass mark change without new calls. Requiring the free check as well gains 2 points and loses 2, so it isn't worth a second rule.
- **Cost**: $0.10 per million input tokens and $0.50 per million output tokens (Claude API reference, cached 2026-12-10). 316 calls cost about $0.02.
- **Tuning (2026-12-27)**: four rounds of `npm run judge` on the same 316 labels through AI Gateway, $0.086 in total, no refusals and no unusable answers. Each cell is off-topic rejected / on-topic lost at pass mark 50:

  | Round | Wording | Thinking | Tune half (163) | Check half (153) | All |
  |---|---|---|---|---|---|
  | 1 | first | off | 92.4 / 9.3% | 89.2 / 10.1% | 90.7 / 9.7% |
  | 2 | first | low | 97.0 / 13.4% | 95.9 / 11.4% | 96.4 / 12.5% |
  | 3 (chosen) | clearer | off | 87.9 / 7.2% | 94.6 / 6.3% | 91.4 / 6.8% |
  | 4 | clearer | low | 86.4 / 9.3% | 89.2 / 10.1% | 87.9 / 9.7% |

  The clearer wording says that privacy and internet law count even when the product is a consumer gadget, and names programming techniques. In round 3, pass marks 40 to 60 give the same result on the tune half; 50 is the middle. The rounds differ by a few points from chance alone, so this isn't proof of SC-007a: that needs the fresh labels.
- **Limits**: the tests judged single Items. Production judges Stories, which can have more text.
- **Alternatives**: a yes/no answer (no pass mark to tune); several Stories in one call (cheaper, but one bad answer loses them all, and the cost is already tiny).

## R15. Private summaries (2027-01-01)

- **Decision**: write Private summaries in the production pipeline, after the Relevance check, up to a total. Publish with a links-only Headline in the same transaction, then let the summary replace it.
- **Rationale**: it proves the real path (gateway, ledger, limits, storage) on real Stories, as Constitution IV asks, and the summaries are ready when the bar comes down. Publishing first keeps SC-001 when more than 40 Stories cross the bar at once.
- **Alternatives**: a local tool only (doesn't prove the deployed path); Publishing after the summary is written (a model outage would stop Publishing); a separate table for test summaries (a second storage path to keep in step).
- **Fallback trial outside the run**: a switch that forces the fallback in production would store worse summaries and risk staying on. The trial calls the same adapter with the same input.
- **Cost**: a one-Item request is bounded by about 8,300 input tokens (counted in bytes) and 1,024 output tokens, so about $0.0016 at the prices in R14. The real cost should be near a third of that.
- **Measured in production on 2027-01-01**: 7 active Stories at the check bar have a passing verdict; 1 active Story there has only X Items; Workers AI uses 250 to 450 of its 10,000 daily Neurons.

## R16. Finds and fake repos (2027-01-01)

- **Interest test**: the Admin labelled 120 Stories with a verdict, fast and by "would I read this?". The Relevance check rejected 28 of 78 unwanted Stories and lost 6 of 28 wanted ones. The labels don't follow the written scope rules, so they don't measure SC-007a.
- **Find test**: Haiku sorted 299 Stories of the last 7 days into Find, Big news or other, with a score and an unsafe flag ($0.028). The Admin then labelled 40 without seeing the results:

  | Haiku | Save | Big news | No | Unsure |
  |---|---|---|---|---|
  | Find, top 18 by score | 2 | 1 | 5 | 10 |
  | Find, 8 random others | 5 | 0 | 2 | 1 |
  | Big news, top 6 | 0 | 5 | 1 | 0 |
  | Other, 8 random | 0 | 1 | 2 | 5 |

  The sorting looks usable; the score for Finds doesn't. All 7 saved Stories had a Hot score below 1, 6 of them below 0.5.
- **Fake repos**: of 119 GitHub repos still online, 41 were flagged by Haiku. Share of repos with each sign:

  | Sign | Flagged | Not flagged |
  |---|---|---|
  | Owner's account under 90 days old | 23 of 41 | 14 of 78 |
  | 100+ stars, at most 2 forks | 31 of 41 | 12 of 78 |
  | Owner has at most 3 followers | 30 of 41 | 12 of 78 |
  | At least 2 of the 3 | 31 of 41 | 10 of 78 |

  Of the 10 that Haiku missed, at least 8 look fake by name and description, one of them saved by the Admin. At least one looks real. Nobody confirmed any repo as malware.
- **Decision**: fail on Haiku's flag or on 2 of the 3 signs. The same repos were used to choose the limits, so SC-007c needs new ones.

## R17. Ranking Finds (2027-01-01)

- **Decision**: rank by Haiku's score with the README or model card as input; minimum 55; at most 12 Finds a day from one Source and 2 papers. No stars.
- **Live test**: 200 Stories ($0.044 with the first call). 44 were stopped by 2 or more signs. Haiku called 109 Finds and wrote 108 summaries; 61 passed validation and 31 failed for copied text. In the random part of the sample, Finds scoring 55 or more came to about 19 a day from GitHub, 12 from papers and 2 from Hacker News, so about 16 remain after the limits. These rates rest on 102 Stories.
- **Ranking rules**: Claude labelled 40 Finds as a stand-in for the Admin. AUC on the 34 sure ones: Haiku's score 0.83, stars per day 0.88, both together 0.89, Hot score 0.53. Within GitHub: 0.86, 0.65 and 0.87. These labels are not the Admin's and come from the same model family as Haiku, so they can't prove the choice.
- **Advice**: Codex `gpt-6.2-sol`, GLM 5.4, Gemini Neon, Claude Sonnet 5.6 and 4.6 reviewed the numbers, without Story texts. All said the labels can't justify the combined rule. Codex, GLM and Gemini preferred Haiku's score alone; GLM and Gemini asked for a limit per Source. Sonnet 5.6 asked for a minimum score, a look at download links and a later re-check of Published repos.
- **Summary test** (2027-01-02, T124): the 79 recorded Finds scoring 55 or more, with the wording of `summaryPrompt.ts` as first written, in two halves. 60 passed on the first answer and 75 (95%) after one correction call: 37 of 40, then 38 of 39 in the half held back. The 4 failures were three copied phrases and one sentence-count bug, fixed since. Cost: $0.022, about $0.0003 a Find. One recorded fallback summary took 15 seconds and 51 Neurons, and was valid.
- **Not followed**: dropping Big news (the Admin chose to keep it); showing suspicious repos with a label instead of stopping them (one harmful link costs more than a missed project); labels by the Admin.

## Open (unconfirmed, low impact)

- bge-m3 max input tokens and batch size: inputs are ≤ ~600 chars and batches of 50 to start; tested.
- Whether X invoices match the per-resource prices for empty responses. The ledger treats a confirmed zero-post response as free and retains the estimate when the response cannot establish the count.
- Thinking can be fully disabled on Haiku 5.5 at effort `high` or lower; `disabled` with low effort and a JSON schema was accepted by the direct API on 2026-12-25 and through AI Gateway on 2026-12-27.
