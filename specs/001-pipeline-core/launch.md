# Launch checklist: Pipeline core

Do these in order. Tick each box when it is done.

## Before the first deploy

- [x] **X spending limit.** In the X Developer Console, set the spending limit to $5. This is the
      backstop behind Lexer's own ledger (FR-031).
- [x] **AI Gateway spend limit.** Add a spend-limit rule for provider `anthropic`, a little above $3
      (for example $3.25). This is the backstop behind the Haiku ledger (FR-029).
- [x] **D1 database.** `npx wrangler d1 create lexer`, paste the id into
      `apps/pipeline/wrangler.jsonc`, then
      `npx wrangler d1 migrations apply lexer --remote`.
- [x] **Seed.** From `apps/pipeline`, generate the seed SQL and apply it remotely (Sources,
      Watchlist, settings, Relevance check references):
      `npx tsx scripts/seed.ts && npx wrangler d1 execute lexer --remote --file=seed/.local.sql`.
      Then set the bar high so nothing is Published yet:
      `npx wrangler d1 execute lexer --remote --command "update settings set value='99' where key='publish.bar'"`.
- [x] **Secrets.** Run `npx wrangler secret put <NAME>` from `apps/pipeline` for each of:
      `ANTHROPIC_API_KEY`, `AI_GATEWAY_TOKEN`, `X_BEARER`, `GITHUB_TOKEN`, `HF_TOKEN`,
      `ADMIN_ALERT_WEBHOOK`. Optional: `HEARTBEAT_URL`, pinged after each completed run.
      Set the vars `AI_GATEWAY_ACCOUNT` and `AI_GATEWAY_ID` in
      `wrangler.jsonc`.
      The repo-root `.dev.vars` holds them under these same names.

## Deploy and record

- [x] **Deploy** with `publish.bar = 99`: `npx wrangler deploy` from `apps/pipeline`.
- [x] **Check the first runs.** After the first scheduled run, read the latest `runs` row
      (status, stage, stats) and `run_sources`. Confirm the hourly watchdog cron runs.
- [x] **Wait 3–5 days** so real Items, observations and Star snapshots build up.

## Haiku Relevance check (T099–T100)

- [ ] **Migrate** before the deploy: `npx wrangler d1 migrations apply lexer --remote` (0008).
- [ ] **Deploy** with `npm run deploy`, which also inserts the three missing `relevance.*` settings.
- [ ] **Check the next run**: `stats.relevance` in `runs`, the `verdict_*` columns of `stories`, Haiku
      spend, and that nothing was Published while `publish.bar` is 99.
- [ ] **Label** 100 fresh Stories, at least 30 off-topic, without looking at Haiku's score. SC-007a
      needs ≥ 85% of off-topic rejected and ≤ 10% of on-topic lost before the bar comes down.

## Calibrate (T078–T079)

Don't start yet: the calibration tool needs repair first. Follow steps A6 to A10 in
`docs/PLAYBOOK.md`, which holds the current status.

- [ ] **Export** the data:
      `npx wrangler d1 export lexer --remote --output=tools/calibrate/data/dump.sql`.
- [ ] **Label** 100+ real Items in `tools/calibrate/labels.jsonl`, including boundary pairs
      (see `tools/calibrate/README.md`).
- [ ] **Run** `npm run calibrate -- --labels tools/calibrate/labels.jsonl` and pick settings that meet
      SC-003 (≥ 90% placed correctly, < 5% duplicate Published Stories) and SC-009
      (10–25 Published per day).
- [ ] **Apply** the chosen `match.t_match`, `match.t_anchor`, `relevance.threshold` (free check),
      `hot.map_knots` and `publish.bar` with `wrangler d1 execute lexer --remote --command "update settings ..."`.

## Terms and content

- [x] **X deletion terms.** Confirm the current X Developer Agreement against FR-007b: X Items are
      read once, their text is cleared 30 days after their Story closes, and an Admin report clears
      it at once (`npm run clear-item`). If the agreement needs more (for example compliance
      streams), stop and plan it before launch (research R13).
      Checked 2026-10-27: see research R13. Admin decision: keep FR-007b as is, and delete within
      24 hours when X or the post's author asks.
- [ ] **Copied text spot check.** Before each release, read 20 Published Stories and confirm none
      contains copied article text (SC-008).
