# Quickstart: Pipeline core

How to run, test and calibrate the pipeline locally. Secrets are already in `.dev.vars` (step 0).

## Setup

```sh
npm install
cd apps/pipeline
npx wrangler d1 create lexer                    # once; paste the id into wrangler.jsonc
npx wrangler d1 migrations apply lexer --local
npm run seed:local                               # sources, watchlist, settings, relevance_references
```

## Test

```sh
npm test                    # all Vitest projects (domain + sources + run), no network
npm run test:domain         # pure modules only; fastest red-green loop
npx tsc -b                  # type check
```

Domain tests are the test-first entry point (Constitution II). Source tests replay `test/fixtures/`: handwritten files for edge cases, and each free Source's real, sanitized `recorded.json` (Constitution IV).

## Run one pipeline run locally

```sh
npx wrangler dev --test-scheduled
curl "http://localhost:8787/__scheduled?cron=0+*/3+*+*+*"      # a run
curl "http://localhost:8787/__scheduled?cron=17+*+*+*+*"       # the watchdog
npx wrangler d1 execute lexer --local --command "select id,status,stage,stats from runs order by started_at desc limit 1"
```

A local run calls real Sources and Workers AI. Haiku is called only when `ANTHROPIC_VIA_GATEWAY` is `1`: `wrangler.jsonc` sets it for the deployed Worker, and `.dev.vars.example` sets it to `0`, so local runs use the Gemma fallback and cost nothing. Wait for a run to finish before querying the local database: a second `wrangler d1 execute --local` writing or reading mid-run can make the run fail with `SQLITE_BUSY`. A first run on an empty database takes a couple of minutes, because the RSS feeds return their whole history (stored as backfill). `wrangler.jsonc` pins `account_id`, so wrangler picks the right account even when your login can see several.

## Record fixtures

```sh
npm run record -- hn hf-models hf-papers github rss:openai rss:deepmind rss:huggingface rss:github rss:cloudflare   # overwrites test/fixtures/<source>/recorded.json
npm run record -- x --allow-x-spend                          # X only with the explicit flag
```

Each recording holds the sanitized responses the Source's adapter asks for, so a real, allow-listed sample of every free Source may be committed. `test/sources/recorded.test.ts` replays them through the adapters. The rules are in `apps/pipeline/README.md`.

Recording X spends real budget (about $0.005 per post). Record it rarely.

## Calibrate thresholds (before launch)

```sh
npx wrangler d1 export lexer --remote --output=tools/calibrate/data/dump.sql
npm run calibrate -- --labels tools/calibrate/labels.jsonl
```

This prints matching accuracy (SC-003), relevance precision and recall (SC-007a) and Published-per-day (SC-009) for candidate settings. Apply the chosen values:

```sh
npx wrangler d1 execute lexer --remote --command "update settings set value='0.82' where key='match.t_match'"
```

## Deploy

```sh
npx wrangler deploy
npx wrangler secret put ANTHROPIC_API_KEY    # and X_BEARER, GITHUB_TOKEN, HF_TOKEN, ADMIN_ALERT_WEBHOOK, AI_GATEWAY_*
```

Also set the X Developer Console spending limit to $5, and an AI Gateway spend-limit rule (provider `anthropic`) a little above $3 as backstops.
