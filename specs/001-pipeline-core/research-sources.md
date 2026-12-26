# Research: platform and Source API facts for Feature 1 (Pipeline core)

All facts retrieved **2026-10-25** from primary sources (official docs, API references, first-party pricing pages, live API responses). "Unconfirmed" = not stated by a primary source; do not rely on it without testing.

## 1. Cloudflare

### Workers Paid: Cron Trigger invocation limits ([limits](https://developers.cloudflare.com/workers/platform/limits/))
- CPU time per Cron Trigger: **30 s** for intervals < 1 h; **15 min** for intervals >= 1 h. Our `0 */3 * * *` gets 15 min CPU.
- Wall-clock duration for Cron Triggers: **15 min** regardless of interval.
- Subrequests per invocation: **10,000** default, configurable up to 10 million.
- Memory: **128 MB per isolate** (JS heap + Wasm), not per invocation.
- Simultaneous outgoing connections: **6** per invocation waiting for response headers; extras queue.

### Queues ([limits](https://developers.cloudflare.com/queues/platform/limits/), [pricing](https://developers.cloudflare.com/queues/platform/pricing/))
- Message size **128 KB** (~100 B metadata counts). `sendBatch`: max 100 messages or 256 KB.
- Consumer batch size max **100**; max batch wait **60 s**.
- Throughput **5,000 msg/s per queue** (exceeding throws `Too Many Requests`).
- Consumer concurrency 250; consumer wall clock 15 min; consumer CPU **30 s default, up to 5 min** (`limits.cpu_ms`).
- Retries max 100; retention up to 14 days (default 4 days on Paid); `delaySeconds` up to 24 h.
- Pricing (Paid): **1,000,000 operations/month included**, then **$0.40/M**. 1 op per 64 KB written/read/deleted; typical message = 3 ops; each retry adds a read.

### D1 ([limits](https://developers.cloudflare.com/d1/platform/limits/), [pricing](https://developers.cloudflare.com/d1/platform/pricing/))
- Max DB size **10 GB**; account storage 1 TB.
- Max string / BLOB / row size **2,000,000 bytes (2 MB)**.
- Max SQL statement length **100,000 bytes**.
- Max bound parameters per query **100**. Max columns per table 100.
- Queries per Worker invocation **1,000**; a `db.batch()` counts as **one** query.
- Max query duration 30 s.
- Paid included: **25 billion rows read/month** (then $0.001/M), **50 million rows written/month** (then $1.00/M), **5 GB storage** (then $0.75/GB-month).

### Workers AI ([pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/))
- **$0.011 per 1,000 Neurons**; **10,000 Neurons/day free** on both Free and Paid, reset 00:00 UTC.
- `@cf/baai/bge-m3`: **1,075 Neurons per M input tokens** ($0.012/M per pricing page; [model page](https://developers.cloudflare.com/workers-ai/models/bge-m3/) says $0.0118/M).
  - Output dimensions **1,024**, cosine ([AI Search supported models](https://developers.cloudflare.com/ai-search/configuration/models/supported-models/); upstream [HF card](https://huggingface.co/BAAI/bge-m3) also 1024).
  - Max input tokens: **conflicting**. Model page says context window **60,000**; AI Search table says **512** input tokens (maybe an AI Search limit); upstream model 8,192. Treat as unconfirmed; truncate Item text ourselves (e.g. title + first ~400 tokens) and set `truncate_inputs: true`.
  - Input: `text` (string or array of strings, per usage examples) or `contexts[]` / `query`; `truncate_inputs` default false ([sync-input.json](https://developers.cloudflare.com/workers-ai/models/bge-m3/sync-input.json)). **Max batch size per request: unconfirmed** (no `maxItems` in schema).
- Gemma models in catalog ([models](https://developers.cloudflare.com/workers-ai/models/)):
  - **`@cf/google/gemma-4-26b-a4b-it`** (not beta): 256k context, function calling, batch; $0.100/M in, $0.300/M out = **9,091 / 27,273 Neurons per M in/out** ([model page](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/), pricing).
  - `@cf/aisingapore/gemma-sea-lion-v4-27b-it` (31,876 / 50,488 Neurons per M). `gemma-2b-it-lora`, `gemma-7b-it-lora` are Beta. `@cf/google/gemma-3-12b-it` still on pricing page but its model page returns **404** (likely removed).
  - Structured output: gemma-4 input schema accepts `response_format` with `json_object` and `json_schema` (+`strict`) ([sync-input.json](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/sync-input.json)). But the [JSON mode page](https://developers.cloudflare.com/workers-ai/features/json-mode/) lists **no Gemma model** among supported models, says compliance is **not guaranteed** (error "JSON Mode couldn't be met"), and no streaming. => Gemma JSON-schema adherence **unconfirmed**; validate output and retry/fallback.

### Vectorize (for comparison) ([limits](https://developers.cloudflare.com/vectorize/platform/limits/), [pricing](https://developers.cloudflare.com/vectorize/platform/pricing/))
- Paid: 20M vectors/index, max **1,536 dims**, topK 50 (with values/metadata) or 100, metadata 10 KiB/vector, upsert 1,000 vectors/batch from Workers. Dimension count fixed at index creation ([create indexes](https://developers.cloudflare.com/vectorize/best-practices/create-indexes/)).
- Included/month: **50M queried vector dimensions**, **10M stored vector dimensions**; overage $0.01/M queried dims, $0.05 per 100M stored dims.
- At 1,024 dims: 10M stored dims ~= **9,765 vectors**; 50M queried dims ~= **48,800 queries/month** free.

### AI Gateway
- **Spend limits** exist (changelog [2026-06-05](https://developers.cloudflare.com/changelog/post/2026-06-05-spend-limits/); [docs](https://developers.cloudflare.com/ai-gateway/features/spend-limits/)):
  - Rule = dollar budget over a rolling or fixed window; scoped by provider, model or metadata; max 20 rules/gateway.
  - When exhausted, gateway **blocks with HTTP 429** until window resets (a blocking cap).
  - **Not exact**: cost is a best-effort estimate from token counts and model pricing; recorded after completion, so **concurrent bursts can overshoot**. Only for "models with known pricing"; applies to Unified Billing and BYOK. Key-in-request (`x-api-key`) coverage **unconfirmed**.
  - Monthly window: changelog shows only daily examples; current API `window` is a plain number with unit **unconfirmed**. Old account-level spending-limit API (daily/weekly/monthly) is deprecated and returns 403 ([API ref](https://developers.cloudflare.com/api/resources/ai_gateway/subresources/billing/subresources/spending_limit/methods/create/)).
  - Whether the gateway has pricing for `claude-haiku-5-5` (released 2026-10-07): **unconfirmed**.
  - Account [Budget alerts](https://developers.cloudflare.com/billing/manage/budget-alerts/) are email-only, do not cap.
- Calling Anthropic ([provider docs](https://developers.cloudflare.com/ai-gateway/usage/providers/anthropic/)): base URL `https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}/anthropic`, append `/v1/messages`; headers `x-api-key` (omit with BYOK/Unified Billing), `anthropic-version: 2023-06-01`, `cf-aig-authorization: Bearer <token>` for authenticated gateways. Anthropic SDK works with `baseURL` set to that URL.
- Cost logging: [Logs list API](https://developers.cloudflare.com/api/resources/ai_gateway/subresources/logs/methods/list/) entries have `cost` (optional number), `tokens_in`, `tokens_out`, `model`, `provider`, `created_at`; filter by `created_at`. [Costs docs](https://developers.cloudflare.com/ai-gateway/observability/costs/): estimate only, needs model name + token counts in the response; provider dashboard is source of truth; custom per-request costs supported.

## 2. Source APIs

### Hacker News ([HackerNews/API](https://github.com/HackerNews/API))
- Base `https://hacker-news.firebaseio.com/v0/`. `/v0/topstories.json` = **up to 500** IDs (includes jobs).
- `/v0/item/{id}.json` fields: `id`, `by`, `time` (Unix), `type` (job/story/comment/poll/pollopt), `url`, `score`, `descendants` (total comments), `title`, `kids`, `dead`, `deleted`.
- Rate limit: "There is currently **no rate limit**." No batch endpoint: one request per item.

### Hugging Face Hub
- Docs moved to OpenAPI ([api](https://huggingface.co/docs/hub/api), [openapi.json](https://huggingface.co/.well-known/openapi.json)).
- Trending models: `GET https://huggingface.co/api/models?sort=trendingScore&limit=N&expand[]=likes&expand[]=downloads&expand[]=trendingScore&expand[]=createdAt`. Verified by live call 2026-10-25: returns `id`, `likes`, `downloads`, `trendingScore`, `createdAt`. Note: `/api/models` list is **not** in the OpenAPI spec, so its `sort` values are confirmed only by live behavior.
- Alt: `GET /api/trending?type=model&limit=` (limit max **20**) (OpenAPI).
- Active-Story rechecks use `GET /api/models/{namespace}/{repo}` for model likes ([Hub client API](https://huggingface.co/docs/huggingface_hub/package_reference/hf_api#huggingface_hub.HfApi.model_info)) and `GET /api/papers/{paperId}` for paper upvotes ([Hugging Face paper API guidance](https://huggingface.co/buckets/huggingface/skills/tree/skills/huggingface-papers/SKILL.md?code=true)); only identities absent from the discovery lists need these reads.
- Daily papers: `GET /api/daily_papers` params `date` (YYYY-MM-DD), `week`, `month`, `limit` (default 50, **max 100**), `p` (page), `submitter`, `sort` (`publishedAt` | `trending`). Response items include `paper.upvotes`, `numComments`, `publishedAt`, `submittedOnDailyAt`, `title`, `id`, `githubRepo`, `githubStars`, `ai_summary` (OpenAPI).
- Rate limits ([rate-limits](https://huggingface.co/docs/hub/rate-limits)), 5-min fixed windows, "api" bucket: **anonymous 500 per IP**, **free user 1,000**, PRO 2,500. 429 on excess; `RateLimit` / `RateLimit-Policy` headers (live: `q=500;w=300` anonymous). Send an `HF_TOKEN`.

### X API (official)
- Pay-per-use ([pricing](https://docs.x.com/x-api/getting-started/pricing)): **Post read $0.005 per resource returned**; **User read/lookup $0.010**; owned reads $0.001. Same resource re-requested within same 24 h UTC window not re-charged ("soft guarantee"). Cap 3M Post reads/month on pay-per-use. No free tier described (promo credits only).
- Spend controls (Developer Console): **Spending limit per billing cycle; requests blocked once reached**. Prepaid credits: when they run out requests are blocked (balance can go slightly negative). Auto-recharge optional.
- User posts: `GET https://api.x.com/2/users/{id}/tweets`; `max_results` **5-100**, `since_id`, `start_time`/`end_time`, `exclude=replies,retweets`, `pagination_token` ([docs](https://docs.x.com/x-api/users/get-posts)).
- `public_metrics` per docs page: `repost_count`, `reply_count`, `like_count`, `quote_count`, `bookmark_count`, `impression_count`; field selector shown as `post.fields`. (Historically `tweet.fields` / `retweet_count`; check against a live response.)
- Rate limits ([rate-limits](https://docs.x.com/x-api/fundamentals/rate-limits)): `/2/users/:id/tweets` 10,000/15 min per app; `/2/users/by/username/:username` and `/2/users/by` 300/15 min per app.
- Whether a request returning 0 posts (e.g. `since_id` with nothing new) is charged: **unconfirmed** (pricing is "per resource returned", which implies $0).

### GitHub REST
- Search ([search](https://docs.github.com/en/rest/search/search)): `GET /search/repositories?q=created:>YYYY-MM-DD&sort=stars&order=desc&per_page=100`; sort options `stars|forks|help-wanted-issues|updated`. **Up to 1,000 results per search**; `per_page` max 100 (=10 pages). Search rate limit **30 req/min authenticated**, 10/min unauthenticated. Version header `X-GitHub-Api-Version: 2026-03-10`.
- Single repo: `GET /repos/{owner}/{repo}` returns `stargazers_count`, `created_at`, `pushed_at` ([repos](https://docs.github.com/en/rest/repos/repos#get-a-repository)).
- Core limits ([rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)): unauthenticated 60/h per IP; **PAT 5,000/h**; GitHub App installation 5,000/h baseline. Secondary: max 100 concurrent, **900 points/min** (GET = 1 point), 90 s CPU per 60 s.
- **`User-Agent` header is required**; requests without one are rejected ([getting started](https://docs.github.com/en/rest/using-the-rest-api/getting-started-with-the-rest-api)).
- Whether 304 conditional responses are free for `/repos/{owner}/{repo}`: **unconfirmed** from fetched pages.

## 3. Anthropic: Claude Haiku 5.5
- Model id **`claude-haiku-5-5`** (dateless pinned snapshot; alias is the same). Released 2026-10-07; retirement not before 2027-10-07 ([overview](https://platform.claude.com/docs/en/models/haiku-5-5/overview), [models](https://platform.claude.com/docs/en/about-claude/models/overview)).
- Pricing for prompts **<= 100k tokens** ([pricing](https://platform.claude.com/docs/en/about-claude/pricing)): **$0.10/MTok input, $0.50/MTok output**; cache write 5 min $0.125, 1 h $0.20; cache read **$0.01/MTok**. Prompts > 100k: $0.50 in / $2.50 out. Batch API 50% off. US-only `inference_geo` = 1.1x.
- Prompt caching: min cacheable prompt **512 tokens**; TTL 5 min default (refreshed on use) or 1 h ([prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)).
- Structured outputs **GA**, no beta header: `output_config.format = {type: "json_schema", schema}`; `claude-haiku-5-5` listed as supported. Not supported: `minLength`/`maxLength`, numeric `minimum`/`maximum`, recursive schemas; `additionalProperties` must be `false`; enum casing may differ ([structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)).
- Adaptive thinking on by default, default effort `medium`; omit `temperature`/`top_p`/`top_k`. New tokenizer: ~30% more tokens than Haiku 4.5 for same text. Whether thinking can be fully disabled on Haiku 5.5: **unconfirmed** (check Models API `capabilities.thinking.types.disabled`).
- Context 1M, max output 128K.

## Implications for plan.md

Assumed volume: a few hundred new Items per run, 8 runs/day (~240/month).

1. **One cron invocation fits all Sources**, but code to the limits:
   - Subrequests: HN alone = 1 + up to 500 item fetches; plus HF (~3), GitHub search (<=10 pages) + one `/repos` call per tracked repo, RSS feeds, X (1 per Watchlist account), Workers AI, AI Gateway. Well under 10,000.
   - **6 concurrent connections** is the real throughput limit: 500 HN item fetches at ~100-200 ms each with concurrency 6 ~= 10-20 s. Fine within 15 min wall clock.
   - CPU 15 min is ample. Memory 128 MB: stream/process per Source, don't keep all raw payloads.
   - **D1 1,000 queries/invocation**: per-Item statements would blow this up. Use `db.batch()` (counts as 1) and multi-row INSERTs, keeping each statement <= 100 bound params (e.g. 10 columns => 10 rows/statement) and <= 100 KB.
   - Option: use Queues to fan out per-Source or per-stage work for isolation (one failing Source doesn't kill others, US-1 #4). Volume ~300 msgs x 3 ops x 240 runs ~= 216k ops/month, inside the 1M included. Consumer CPU defaults to 30 s; raise `limits.cpu_ms` if a consumer does clustering.
2. **Embeddings fit the free tier.** 300 Items x ~200 tokens x 8 runs ~= 480k tokens/day ~= 520 Neurons/day, vs 10,000 free. Relevance reference examples are negligible. Truncate text ourselves since the bge-m3 input limit is inconsistent in the docs. Batch size per call unconfirmed: start with small arrays (e.g. 50) and test.
3. **Brute-force cosine in D1/Worker is viable; Vectorize optional.** 72 h window ~= 24 runs x 300 = ~7,200 vectors x 4 KB (Float32 BLOB) ~= 29 MB if read in full every run. That nears the 128 MB isolate budget, so compare against per-Story centroids (far fewer rows) or read in pages. Rows read ~= 7,200 x 240 = 1.7M/month, vs 25B included. CPU ~= 300 x 7,200 x 1,024 ~= 2.2 G multiply-adds: seconds, OK.
   - Vectorize cost: ~72k queries/month x 1,024 dims ~= 74M queried dims, i.e. ~24M over the free 50M (~$0.24). Stored ~= 7,200 x 1,024 = 7.4M dims, under the free 10M.
   - Either is cheap. D1-only avoids a second store and the 72 h expiry sync.
4. **Gemma fallback** (`@cf/google/gemma-4-26b-a4b-it`): ~40 summaries/day x (1k in + 300 out) = 40k in + 12k out ~= 364 + 327 ~= **~690 Neurons/day**. Fits the free tier, which is shared with embeddings (~1,200/day total, vs 10,000). JSON-schema adherence isn't guaranteed: validate and treat failure as "no summary this run".
5. **Haiku cost is far below the cap.** ~40 calls/day x (1k in + ~500 out incl. thinking) ~= 1.2M in + 0.6M out per month ~= $0.12 + $0.30 = **~$0.42/month** (assumes thinking tokens bill as output, unconfirmed here; set effort `low` or test). A system prompt >= 512 tokens can be cached at $0.01/MTok, but only within a 5-min TTL. Same-run calls benefit.
6. **The $3 Haiku cap must be enforced by us; AI Gateway is only a backstop.**
   - The gateway's spend limit is blocking (429), but it's a best-effort estimate and eventually consistent.
   - Its monthly window and Haiku 5.5 pricing coverage are unconfirmed.
   - Plan: check the cap and reserve each call's estimate in D1 before sending it. Reconcile against known `usage` at the published price and keep the estimate when the billing outcome is unknown. Degrade at the cap (skip or use Gemma).
   - Additionally configure a gateway spend-limit rule (provider = anthropic) slightly above $3 as a hard safety net. Optionally reconcile with Logs API `cost`.
7. **X $5 cap is tight: ~1,000 Post reads/month** (~4 per run, ~33/day).
   - Resolve Watchlist handles to user IDs **once** ($0.01 each) and store them.
   - Poll with `since_id` and `exclude=replies,retweets`. `max_results` min is 5, but billing is per resource returned. Dedup within a 24 h UTC window helps.
   - Watchlist size x posting rate must stay within ~33 posts/day. Consider polling X less often than every run.
   - Enforce our own counter in D1. Also set the Developer Console spending limit to $5, which blocks requests and is the real hard cap.
8. **GitHub**: search `created:>now-7d sort:stars`, up to 10 pages = 10 search calls/run, under 30/min.
   - Star snapshots use `GET /repos/{o}/{r}`: 1 core call per tracked repo per run. With a PAT that's 5,000/h, but keep under 900/min secondary, so cap tracked repos (e.g. <= 1,000/run) and pace requests.
   - Must send `User-Agent` and a token.
9. **Hugging Face**: always send an HF token. Anonymous limits are per IP, and Workers egress IPs are shared/unknown.
   - Use `/api/models?sort=trendingScore&expand[]=...` (not in OpenAPI: add a contract test) and `/api/daily_papers?date=...&limit=100` with `paper.upvotes`.
10. **HN**: no rate limit or batch API. Fetch topstories, then items with concurrency <= 6; apply the 20-point floor after fetching.
