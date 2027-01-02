# pipeline

The `lexer-pipeline` Worker. Every 3 hours it fetches Items from the v1 Sources, groups them into
Stories, scores them, decides which are Published, summarizes the Published ones and alerts the Admin
about failures. Domain terms (Source, Item, Story, Hot score, Bump, ...) are defined in
[`GLOSSARY.md`](../../GLOSSARY.md); the design is in
[`specs/001-pipeline-core/`](../../specs/001-pipeline-core/).

## Schedules

| Cron | Runs |
|---|---|
| `0 */3 * * *` | `runPipeline`: one full run |
| `17 * * * *` | `watchdog`: alerts the Admin when no run has completed for 9 hours |
| `* * * * *` | Checks D1 for a pending Admin run request |

## Run now

From `apps/pipeline`, run `npm run run-now` to request one production run. The next eligible minute
tick starts it once at least 30 minutes have passed since the last run started, the next scheduled
slot is at least 30 minutes away, and no active lease remains. Any scheduled run that starts while
the request is pending serves it. Repeating the command while a request is pending keeps one request.

The watchdog marks an expired manual run as failed and alerts the Admin. Manual runs have no retries.

## What a run does

A run takes a lease in `runs` (one run at a time), loads `settings` into a frozen `Config`, then runs
these stages in order. Each stage records `runs.stage` when it finishes, so a repeated run of the same
3-hour slot resumes after the last finished stage.

| Stage | File | What it does |
|---|---|---|
| `fetched` | `src/run/stages/fetch.ts` | Fetches every enabled Source concurrently (3-minute deadline each), stores Items, activity observations and Star snapshots, and records one `run_sources` row per Source. A failing Source never stops the others. |
| `embedded` | `src/run/stages/embed.ts` | Embeds new Items with Workers AI bge-m3 and caches each Item's similarity to the Relevance check references. Stops at 95% of the daily free Neuron allowance; the rest wait. |
| `matched` | `src/run/stages/match.ts` | Runs `storyEngine.advance` once: matches Items to Stories, applies Bumps and the 7-day lifetime, computes Hot scores and the free check, and lists candidates for scoring. The whole result is committed in one batch. |
| `scored` | `src/run/stages/score.ts` | Checks all distinct repos from remaining Items, asks Haiku for Find, Big news, or neither, and selects eligible Stories. The Relevance check asks about at most 40 Stories by default. Both checks share a two-minute limit. The 72-hour window applies only to Finds. Big news must reach the Hot score bar. Publishing requires live mode and a Headline. Eligible Stories without a Headline leave room for the next Story. |
| `maintained` | `src/run/stages/maintain.ts` | Rechecks all remaining repos for Published Stories after 3 and 7 days, with retries until day 14. At most 20 per run, four at once, within 60 seconds. A failed check hides the Story and queues an Admin alert. Also clears expired X text and embeddings for closed Stories. |
| `summarized` | `src/run/stages/summarize.ts` | Writes Headlines and summaries for up to `summary.max_per_run` Stories: Published ones first, then Stories held for a Headline, then Private ones. Haiku gets one correction call when an answer fails validation. After two unusable Haiku answers the Workers AI fallback is asked, and after two of its own no model is. Private summaries use Haiku only. A model that gives no answer three times in a row is not asked again in that run. |
| `alerted` | `src/run/stages/alert.ts` | Updates Source failure streaks and sends every pending Admin alert as one Discord message. |

Pure decision logic lives in `src/domain/` and never touches D1, the network or the clock. A lint rule
keeps it that way.

## Setup

From the repo root:

```sh
npm install
cd apps/pipeline
npx wrangler d1 create lexer                 # once; paste the id into wrangler.jsonc
npx wrangler d1 migrations apply lexer --local
npm run seed:local                           # Sources, Watchlist, settings, Relevance check references
```

`npm install` also points git at `.githooks/pre-push`, which runs the type check, lint and the fast domain
tests before every push. Skip it once with `git push --no-verify`.

Secrets for local runs go in `apps/pipeline/.dev.vars`; `.dev.vars.example` lists the names.
The repo-root `.dev.vars` (written by `scripts/setup-accounts.sh`) holds every account secret under
the same names the Worker reads, so it is the source for `npx wrangler secret put <NAME>`.

## Test

```sh
npm test                 # every Vitest project; no network, no model calls
npm run test:domain      # pure domain modules only (fastest)
npm run bench            # storyEngine benchmark, not part of npm test
npx tsc -b               # type check, from the repo root
npx eslint .             # lint, from the repo root
```

`test/domain` runs in Node. `test/sources` and `test/run` run inside workerd with a local D1 that has
every migration applied.

## Run one pipeline run locally

```sh
npm run dev
curl "http://localhost:8787/__scheduled?cron=0+*/3+*+*+*"     # a run
curl "http://localhost:8787/__scheduled?cron=17+*+*+*+*"      # the watchdog
npx wrangler d1 execute lexer --local --command "select id, status, stage, stats from runs order by started_at desc limit 1"
```

A local run calls the real Sources and Workers AI. Haiku is called only when `ANTHROPIC_VIA_GATEWAY`
is `1`. `wrangler.jsonc` sets it to `1` for the deployed Worker; copy `.dev.vars.example`, which sets
it to `0`, so local runs use the fallback model and cost nothing. Set it to `1` in `.dev.vars` to try
Haiku locally.

## Record fixtures

```sh
npm run record -- hn hf-models hf-papers github rss:openai rss:deepmind rss:huggingface rss:github rss:cloudflare
npm run record -- x --allow-x-spend          # costs real money, about $0.005 per post
```

Each Source overwrites `test/fixtures/<id, with `:` as `-`>/recorded.json`: `{ recordedAt, responses }`,
holding what its adapter asks for at `now = recordedAt` and nothing else. `scripts/sanitizeFixture.ts`
allow-lists every JSON field (3 records per list, 5 Hacker News Items, text cut to 100 characters); a feed keeps
its real XML with its first 3 Items, without `content:encoded`, `content`, `author`, `dc:creator`, `media:*` and
`image`, and with descriptions cut to 100 characters. No headers. The repo is public, so nothing personal may be
in a fixture. `test/sources/recorded.test.ts` replays every fixture through its adapter; a Source that fails to
record is reported and the others are still written.

Tokens come from `.dev.vars`. With the file elsewhere, pass its path: never copy or print it.

```sh
npx tsx --env-file=<path to .dev.vars> scripts/record.ts <source ids>
```

The Relevance check fixture `test/fixtures/haiku/relevance-response.json` was recorded through AI Gateway on 2027-01-01, with
the message ID sanitized. `npm run record` does not cover it. The same holds for the summary fixtures:
`test/fixtures/haiku/summary-response.json` was recorded on 2027-01-01, with its names replaced too, and
`test/fixtures/workers-ai/summary-response.json` on 2027-01-02 from invented input, with its reasoning text shortened.

## Change settings

Every tunable is a row in `settings`, stored as JSON, and takes effect on the next run:

```sh
npx wrangler d1 execute lexer --remote --command "update settings set value='0.82' where key='match.t_match'"
```

| Key | Starting value | Meaning |
|---|---|---|
| `publish.live` | `0` | Set to `1` to Publish Stories that selection chooses. |
| `publish.bar` | `1` | Minimum Hot score for Big news. |
| `publish.find_mark` | `55` | Minimum Relevance check score for a Find. |
| `publish.finds_per_day`, `publish.finds_per_source`, `publish.papers_per_day` | `20`, `12`, `2` | Find limits per UTC day, per Source, and for Hugging Face papers. |
| `publish.news_per_day`, `relevance.news_mark` | `3`, `60` | Daily Big news limit and minimum Relevance check score. |
| `safety.min_account_days`, `safety.min_stars`, `safety.max_forks`, `safety.max_followers` | `90`, `100`, `2`, `3` | Account age, stars, forks and followers used by the Safety check. |
| `hot.tau_hours` | `24` | Hot score decay time constant |
| `hot.rss_contribution` | `0.9` | What one fresh RSS Item adds, once per publisher |
| `hot.cap` | `1.5` | Highest contribution of one Source |
| `hot.map_knots` | `[[0,0],[2,0.35],[5,1.4],[6,1.5]]` | Maps a Source's robust z-score to a contribution |
| `hot.defaults` | per Source, see `seed/settings.json` | Cold-start median and MAD per normalization key until history exists |
| `match.t_match` | `0.8` | Similarity needed to join a Story |
| `match.t_anchor` | `0.7` | Similarity to the Story's anchor Item also needed |
| `relevance.pass_mark` | `1` | Used by the web Admin page. |
| `relevance.max_checks_per_run` | `40` | Limit per run for Relevance checks and for each group of new and repeat Safety checks before selection. `0` turns these checks off. |
| `relevance.threshold` | `0` | Pass mark of the free check used by calibration |
| `relevance.version` | `"1"` | Bump after changing the references to recompute cached values |
| `hn.min_points` | `20` | Hacker News points needed to store an Item |
| `summary.max_per_run` | `40` | Summaries requested per run |
| `budget.haiku_usd` | `3` | Monthly Haiku cap, for Relevance checks and summaries together |
| `budget.x_usd` | `5` | Monthly X cap |
| `budget.workers_ai_neurons_day` | `10000` | Daily Workers AI allowance |

Sources, the Watchlist and the Relevance check references are rows in `sources`, `watchlist` and
`relevance_references`. Set `sources.enabled = 0` to stop fetching a Source.

## Calibrate

Before launch, replay recorded runs against a labelled set to choose the thresholds above. See
[`tools/calibrate/README.md`](../../tools/calibrate/README.md).

## Clear a deleted Item

When a Source owner or the Admin reports a deletion, clear the Item's text at once:

```sh
npm run clear-item -- <item id>
npm run clear-item -- hn:41234567          # or <source id>:<source key>
```

This runs against the remote database, sets `removed_at` and clears the title and excerpt. The Item
then stops counting toward any Hot score.

## Deploy

```sh
npx wrangler d1 migrations apply lexer --remote   # if migrations/ has a new file
npm run deploy                                    # adds missing settings rows, then wrangler deploy
```

`npm run deploy` runs `settings:sync` first. It inserts any key from `seed/settings.json` that the
remote `settings` table lacks, so a new required setting can't reach production without a value;
keys already there keep their production values. `wrangler.jsonc` pins `account_id`, but
`wrangler d1 migrations` still needs `CLOUDFLARE_ACCOUNT_ID=b8a13f24807f3238b3139e4384f2f96e` when
your login sees several accounts.

First launch: see [`specs/001-pipeline-core/launch.md`](../../specs/001-pipeline-core/launch.md).
