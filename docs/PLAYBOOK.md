# Lexer playbook

Everything left to build and launch Lexer, in order. Each step says **when** to do it, **where**
to do it, and the exact prompt or command to use.

This file is the source. `docs/playbook.html` is generated from it with `npm run playbook`, and CI
fails if the HTML is out of date. Edit this file, never the HTML. The HTML adds checkboxes (saved
in your browser), copy buttons and a progress bar.

Spec Kit is the backbone. Matt Pocock's skills, the guard skills, the debate skills, e2e and the
delegate skills plug into specific steps. Domain vocabulary is in `GLOSSARY.md`, binding decisions
are in `docs/adr/`, and the rules are in `.specify/memory/constitution.md`.

## Where things stand (2026-12-12)

| Item | State |
|---|---|
| Step 0: accounts, secrets, DNS | Done 2026-10-25 |
| Feature 1: Pipeline core | Merged (PR #1) and deployed |
| Production pipeline | Fixed and deployed 2026-12-11; runs complete again from 2026-12-12 03:00 UTC (step A1 done) |
| Retro fixes for Feature 1 | Merged (PR #2, step A2 done) |
| Launch checklist, calibration | Waiting for 3–5 days of runs (step A3) |
| Email provider | Cloudflare Email Service (ADR-0009). `digest.lexer.news` onboarded and $1 budget alert in place 2026-12-12; Digest question asked in support case #02485557, answer pending (step A4) |
| Run clean-up | Two runs stuck as `running` (step A5) |
| Features 2–5 | Not started; Feature 2 spec can start during the A3 wait |

---

## Phase A: Finish Feature 1

### A1. Fix the failing production pipeline (done 2026-12-11)

**When:** done · **Where:** PR #2 · **Who:** Claude

Every run from 2026-11-04 09:00 UTC failed in `matchStage`: loading Items with their vectors went
over D1's 50 MB result limit. Fixed by loading Items in pages, skipping Items still unassigned after
the 72h match window (migration 0004), saving the error in `runs.stats`, and fixing the watchdog's
Discord call so stall alerts are sent. Runs complete again from 2026-12-12 03:00 UTC.

Check runs any time:

```
! cd apps/pipeline && npx wrangler d1 execute lexer --remote --command "select id, status, stage, json_extract(stats,'$.error') err from runs order by started_at desc limit 5"
```

### A2. Ship the retro fixes (done 2026-12-12)

**When:** done · **Where:** PR #2, PR #3 · **Who:** Claude, merged on your go

### A3. Launch checklist and calibration

**When:** from about 2026-12-15 (3–5 days of good runs after the fix) · **Where:** Claude Code + `specs/001-pipeline-core/launch.md` · **Who:** Claude prepares, you decide labels

Work through the unchecked boxes in `specs/001-pipeline-core/launch.md`:

1. **Check the first runs.** Done 2026-12-12: runs complete, the hourly watchdog runs and alerts
   reach Discord.
2. **Wait 3–5 days** so real Items, observations and Star snapshots build up.
3. **Export** the data:

   ```
   ! npx wrangler d1 export lexer --remote --output=tools/calibrate/data/dump.sql
   ```

4. **Label** 100+ real Items, including boundary pairs:

   ```
   Help me label 100+ Items from tools/calibrate/data/dump.sql into tools/calibrate/labels.jsonl
   per tools/calibrate/README.md. Show me boundary pairs first; I decide each label.
   ```

5. **Run calibration** and pick settings that meet SC-003, SC-007a and SC-009:

   ```
   ! npm run calibrate -- --labels tools/calibrate/labels.jsonl
   ```

6. **Apply** `match.t_match`, `match.t_anchor`, `relevance.threshold`, `hot.map_knots` and
   `publish.bar` with `wrangler d1 execute lexer --remote --command "update settings ..."`.
7. **Copied-text spot check.** Read 20 Published Stories and confirm none contains copied article
   text (SC-008). Repeat before every release.

### A4. Email switch preparation (Cloudflare Email Service)

**When:** before Feature 3; only the Cloudflare answer is left · **Where:** Cloudflare dashboard + terminal · **Who:** Claude, you relay the answer

See ADR-0009. Lexer now sends email through Cloudflare Email Service, not Amazon SES.

1. **Onboard the sending subdomain.** Done 2026-12-12 with:

   ```
   ! npx wrangler email sending enable digest.lexer.news
   ```

   This adds MX, SPF and DKIM only on `cf-bounce.digest.lexer.news`. The Zoho MX on `lexer.news`
   stays as it is.
2. **Ask Cloudflare whether opt-in Digests are allowed.** Asked 2026-12-12 in support case
   #02485557 (the FAQ says "transactional only"). **Waiting for the answer.** When it arrives,
   record it in ADR-0009. If the answer is no, go back to SES with a new ADR.
3. **Budget alert.** Done: a $1.00 account budget alert already exists (Billing → Billable Usage).
4. **Retire SES** after Feature 3 ships and Cloudflare says yes: delete the `lexer-ses` IAM access key, the SES identity,
   its DKIM and MAIL FROM DNS records, and the `SES_*` lines in `.dev.vars`.

### A5. Clean up runs that die without an error

**When:** any time, small · **Where:** Claude Code · **Who:** Claude (`/tdd`), you review

The 2026-12-12 00:00 run (the big catch-up batch) stopped after `matched` without recording an
error, probably at the Worker's time limit. It and a 2026-11-11 run are still marked `running`
forever. They block nothing, but they make the run history misleading.

```
Implement in apps/pipeline using /tdd: when a run's lease has expired and it is still 'running',
mark it 'failed' with stats.error = "lease expired at <stage>" (in acquireRun or the watchdog).
Then fix the two stuck rows in production.
```

---

## Phase B: Features 2–5

Run the full cycle (Phase C, steps 1–11) once for each feature, in this order. Use a fresh Claude
Code session for each feature, and run steps 1–7 in one unbroken context.

### Feature 2: Web feed

**When:** after Phase A · **Where:** new Claude Code session in this repo · **Who:** Claude, you answer clarifications

Step 1 prompt:

```
/speckit-specify Feature 2 "Web feed" for Lexer. Use GLOSSARY.md terms exactly and respect
docs/adr/*. Build on the Published Stories from Feature 1. Home page shows the Hot feed (sorted
by Hot score, Hot Stories get a badge) with a Latest tab and Topic chips (Models, Tools, Repos,
Industry). Pagination is a "Load more" button backed by crawlable /page/N URLs. Each Story has a
Story page with its Headline, summary, Topic, every Item's link and its Bump timeline, plus a
"previously" link when a Story replaced an older one. The Archive lets readers browse every
Story by date and Topic. Admin page at /admin, behind Cloudflare Access, lets the Admin Pin,
Hide and Merge Stories. Server-rendered Astro on Workers, English only, no tracking cookies
(Cloudflare Web Analytics only), never show copied article text. Out of scope: search, email,
Channels, WebMCP.
```

Extra for this feature: fix `e2e.config.ts` first. `APP_URL` defaults to port 3000, but Astro dev
runs on 4321. Reader-flow e2e tests (step 8):

```
Use the e2e skill: write tests/feed.e2e.ts covering the Hot feed, Topic chip filtering and
/page/2 pagination, with locator assertions on the outcome. Agent steps only where the UI is fuzzy.
```

### Feature 3: Email Digest

**When:** after Feature 2 is merged, and after A4 · **Where:** new Claude Code session · **Who:** Claude, you answer clarifications

Step 1 prompt:

```
/speckit-specify Feature 3 "Email Digest" for Lexer. Use GLOSSARY.md terms exactly and respect
docs/adr/* (Cloudflare Email Service per ADR-0009). Readers create an email Subscription with no
account: email address, chosen Topics, Cadence daily (default) or weekly. The sign-up form is
protected by Turnstile and rate limits. Double opt-in: nothing is sent until the confirmation
link is clicked. The Digest holds the top 10 Stories from the last 24h (last 7 days for weekly),
grouped by Topic, skipping empty Topics, each with Headline, 1–2 line summary and a link to the
Story page. Daily sends at 07:00 UTC, weekly on Mondays at 07:00 UTC, fanned out through Queues.
Emails go out through the Worker's send_email binding from digest.lexer.news, with HTML and
plain-text parts. Every email carries RFC 8058 one-click unsubscribe headers (List-Unsubscribe
with an HTTPS URL, List-Unsubscribe-Post) plus a visible link; unsubscribing deletes the
Subscription immediately. A Queues event subscription on the sending domain delivers
message.bounced and message.complained events to a consumer that deletes the Subscription on a
hard bounce or complaint. A monthly send counter in D1 stops paid sending at a configured limit
(Constitution V), and E_DAILY_LIMIT_EXCEEDED is retried later, never dropped silently. Store only
the email address, Topics and Cadence; no open or click tracking; reader data never goes to an
LLM. Out of scope: Discord, Telegram, per-timezone sending, accounts.
```

Extra for this feature, at step 3 (Plan):

```
/creator-critic Log File: digest-layout. Brief: Design the daily Digest email for Lexer: top 10
Stories grouped by Topic, Headline + 2-line summary + link to the Story page, one-click
unsubscribe. Constraints: plain-text-friendly, no tracking, renders in Gmail dark mode.
```

```
/research Current Cloudflare Email Service limits (daily quota for new accounts, recipients per
send, header allowlist), event subscription payloads for message.bounced/complained, and local
dev behaviour of the send_email binding. Cite developers.cloudflare.com.
```

### Feature 4: Discord & Telegram Channels

**When:** after Feature 3 is merged · **Where:** new Claude Code session · **Who:** Claude, you answer clarifications

Step 1 prompt:

```
/speckit-specify Feature 4 "Discord & Telegram Channels" for Lexer. Use GLOSSARY.md terms
exactly and respect docs/adr/*. Reuse Feature 3's Digest selection and Cadence. Discord: a
reader pastes a webhook URL for their own server's channel, chooses Topics and Cadence, and
Lexer checks it with a test message before saving the Subscription. The form is protected by
Turnstile and rate limits. A webhook that returns "unknown webhook" or keeps failing deletes
its Subscription. Lexer also posts every daily Digest to its own server's #daily-digest
webhook. Telegram: the bot posts the daily Digest to @lexer_daily and the weekly Digest to
@lexer_weekly; Telegram channels always get every Topic. Same send times as email (07:00 UTC,
weekly on Mondays), fanned out through Queues so one failing Channel never blocks another.
Store only the webhook URL, Topics and Cadence. Out of scope: instant alerts, per-user Telegram
bot chats, Discord bot hosting.
```

### Feature 5: WebMCP tools

**When:** after Feature 4 is merged · **Where:** new Claude Code session · **Who:** Claude, you answer clarifications

Step 1 prompt:

```
/speckit-specify Feature 5 "WebMCP tools" for Lexer. Use GLOSSARY.md terms exactly and respect
docs/adr/*. Expose tools on lexer.news through navigator.modelContext so browser agents can use
Lexer without scraping: get_hot_stories (optional Topic filter), list_stories (by date range and
Topic, paginated), get_story (by id: Headline, summary, Topic, Item links, Bump timeline) and
subscribe_email (email, Topics, Cadence; still goes through double opt-in and the same rate
limits as the form). Tools return structured JSON matching what the Story pages show, only for
Published Stories, never hidden ones. Out of scope: search, write tools other than
subscribe_email, authentication.
```

Extra for this feature, at step 8:

```
Use the e2e skill: write tests/webmcp.e2e.ts that calls each navigator.modelContext tool
(get_hot_stories, list_stories, get_story, subscribe_email) and asserts the returned JSON.
```

---

## Phase C: The per-feature cycle

`/speckit-specify` creates the feature branch automatically. Replace `NNN-feature` below with the
feature's spec folder, for example `specs/002-web-feed`.

### Step 1: Specify

**When:** start of each feature · **Where:** fresh Claude Code session · **Who:** Claude

Use the feature's prompt from Phase B.

### Step 2: Clarify

**When:** right after step 1 · **Where:** same session · **Who:** you answer, Claude records

```
/speckit-clarify
```

If a gap turns out to be a real design question rather than a missing detail, run
`/grill-with-docs` on just that gap. New terms go into `GLOSSARY.md`.

### Step 3: Plan

**When:** after clarify · **Where:** same session · **Who:** Claude, debates with Codex

```
/speckit-plan Stack per constitution: TypeScript, Cloudflare Workers (web + pipeline), Cron every
3h, D1, Queues, Workers AI bge-m3, AI Gateway → Claude Haiku 5.5, Cloudflare Email Service,
Vitest. Design the feature's domain logic as deep modules with small interfaces that can be
tested without bindings or network. Fill the Constitution Check for all 8 principles.
```

When the plan reaches a real fork, run a debate before deciding:

```
/options-challenge Log File: <topic>. Decision Brief: <the decision>. Options: (A) ..., (B) ...,
(C) .... Constraints: <budget, simplicity, testability>.
```

```
/strategy-debate Finalizer: Claude. Log File: <topic>. Topic: <question>. Constraints: <...>.
```

Interface design for a module:

```
/codebase-design Design the interface for the <Module> module from plan.md.
```

Facts the plan needs (runs in the background):

```
/research <API or platform facts plan.md depends on>. Cite primary sources.
```

When a question needs running code to answer, `/handoff` a prototype session, run
`/prototype <the question>` there, then `/handoff` the result back and cite it in `plan.md`. A
big decision gets an ADR through `/domain-modeling`.

### Step 4: Checklist

**When:** after plan · **Where:** same session · **Who:** Claude, you tick

```
/speckit-checklist Requirements quality for: budget caps and fallbacks, failure handling,
privacy (Constitution VII), and Source terms compliance (Constitution VI).
```

### Step 5: Tasks

**When:** after checklist · **Where:** same session · **Who:** Claude

```
/speckit-tasks Mark each task with a delegation lane: [risky], [feature], [ui], or [mechanical].
Domain-logic tasks start with a failing Vitest test. Reader-flow tasks include an e2e test task.
```

### Step 6: Analyze

**When:** after tasks · **Where:** same session · **Who:** Claude, you approve fixes

```
/speckit-analyze
```

Fix every CRITICAL or HIGH finding before writing any code.

### Step 7: Phase boundary

**When:** after analyze is clean · **Where:** same session · **Who:** you

Commit the spec artifacts. Then choose: `/clear` if tasks.md is self-contained (usual), or
`/compact` if the session still holds useful context that isn't written down.

### Step 8: Implement, one task at a time

**When:** after step 7, task by task · **Where:** Claude Code; delegates run Codex or Antigravity · **Who:** Claude or a delegate, Claude reviews

Don't run all of `/speckit-implement` blindly. Work through tasks.md task by task, routed by lane.

A [risky] task with domain logic, done here test-first:

```
Implement T012 from specs/NNN-feature/tasks.md using /tdd. One red-green slice at a time.
Mock only at system boundaries (D1, fetch, AI Gateway, send_email).
```

A [feature] task, delegated to Codex:

```
/codex-delegate Lane: feature. Implement T020 from specs/NNN-feature/tasks.md. Read GLOSSARY.md,
the constitution and plan.md first. Write tests first. Then I review the diff.
```

A [ui] or [mechanical] task, delegated to Antigravity:

```
/agy-delegate Lane: ui. Implement T041 from specs/NNN-feature/tasks.md. Use GLOSSARY.md terms in
UI copy. Server-rendered, crawlable.
```

Check a change in the running app through the e2e MCP:

```
Use the e2e MCP to open http://localhost:4321/stories/<id>, take a screenshot, and check the
Story page shows Headline, Topic, all source links and the Bump timeline.
```

### Step 9: Guards before every commit

**When:** before every commit · **Where:** same session · **Who:** Claude

```
Use test-guard on the tests changed in this task.
Use clean-code-guard on the production diff for this task.
```

If a README or API doc changed:

```
Use docs-guard on the changed docs.
```

Then type check, unit tests, e2e if a reader flow changed, and commit:

```
! npm run typecheck && npm run lint && npm test
```

### Step 10: Review and PR

**When:** end of each feature · **Where:** same session, then GitHub · **Who:** Claude reviews, you merge

```
/code-review against main
```

Then type `/ship` to push and open the PR. Merge when CI passes. CI runs model-free e2e tests and
replays only.

### Step 11: Retro

**When:** after merge, before clearing the session · **Where:** same session · **Who:** Claude, you decide

```
/retro
```

Turn mechanical mistakes into checks (lint rules, hooks) and judgement calls into coding
standards. If the retro changed this playbook, run `npm run playbook`. Then start the next
feature at step 1.

---

## Anytime

| Situation | Prompt |
|---|---|
| Hard bug or flaky test | `/diagnosing-bugs <symptom>` |
| Didn't understand an answer | `/wait-what` |
| A term feels fuzzy or overloaded | `/domain-modeling <term>` |
| Codebase getting tangled (between features) | `/improve-codebase-architecture` |
| Moving work to another directory or harness | `/handoff <what's next>` |
| New credentials or a manual console procedure | `/wizard <procedure>` |
| Big new idea after v1 (e.g. breaking alerts, search) | `/grill-with-docs <idea>`, then step 1 |
| This playbook changed | `! npm run playbook` |

---

## Reference

### Tools at a glance

| Tool | Where it runs | Used in |
|---|---|---|
| Spec Kit `/speckit-*` | Claude | Every feature, steps 1–7 |
| `/grill-with-docs` (Matt) | Claude | Done for v1. Reuse when a new big idea appears |
| `/domain-modeling` (Matt) | Claude | Any step where a term is new or fuzzy |
| `/prototype` + `/handoff` (Matt) | Claude | Step 3, when a question needs running code to answer |
| `/codebase-design` (Matt) | Claude | Step 3, designing module interfaces and seams |
| `/research` (Matt) | Claude, background | Step 3, API and docs facts |
| Debate skills (`strategy-debate`, `options-challenge`, `creator-critic`) | Claude + Codex | Step 3, decisions with real uncertainty |
| `/wizard` (Matt) | You, in a terminal | Accounts, secrets, DNS, console procedures |
| `/tdd` (Matt) | Claude, or a delegate | Step 8, all domain logic |
| `codex-delegate` / `agy-delegate` | Codex / Antigravity | Step 8, well-specified tasks |
| `e2e` skill + e2e MCP | Claude | Step 8, reader flows; checking a change in the running app |
| `test-guard`, `clean-code-guard`, `docs-guard` | Claude, Codex, Antigravity | Step 9, before every commit |
| `/code-review` (Matt) | Claude | Step 10, end of each feature |
| `/ship`, `/pr` | Claude | Step 10, push and PR body |
| `/retro` (Matt) | Claude | Step 11, after each feature |
| `/diagnosing-bugs` (Matt) | Claude | Whenever something breaks in a way that's hard to explain |
| `/improve-codebase-architecture` (Matt) | Claude | Between features, as upkeep |
| `/wait-what` (Matt) | Claude | Any time an answer was unclear |

Not used: Matt's `/to-spec`, `/to-tickets`, `/implement-spec` and `/triage`. Spec Kit's
specify, tasks and implement steps already do that job.

### Delegation lanes

`~/.config/delegate-skills/config.json` maps each kind of work to an implementer. All lanes run at
medium effort. Models checked with `agy models` and `codex` config on 2026-12-11.

| Lane | Implementer | Model | Use for |
|---|---|---|---|
| risky | Codex | gpt-6.1-sol | Hot score, Story matching, budget caps, unsubscribe/privacy, bounce handling, auth |
| feature | Codex | gpt-6.1-terra | Source adapters, D1 queries, Queues consumers, Discord/Telegram senders |
| feature-agy | agy | gemini-4-neon-medium | Same as feature, when Codex quota is low |
| ui | agy | gemini-4-neon-medium | Astro pages and components, Digest email layout |
| mechanical | agy | gemini-4-hydrogen-medium | Renames, wiring config, applying a pattern that already exists |
| fallback | agy | gemini-4-neon-medium | Any lane whose implementer is out of quota (never for risky without Claude's extra review) |

Why these agy models: Neon is Google's balanced tier and scores highest of the Gemini 4 models on
coding-agent benchmarks, with stronger secure-code results than Carbon. Hydrogen is the fast
tier, fine for mechanical work. Carbon is meant for long, deep tasks and isn't needed for Lexer's
small, well-specified tasks. agy also offers Claude Opus/Sonnet 5.5, but those share a separate
quota; check `agy usage` before relying on them.

Rule: Claude reviews every delegated diff and runs the guards before it lands (Constitution IV).

### Other run-books

- `specs/001-pipeline-core/launch.md`: launch checklist for the pipeline
- `apps/pipeline/README.md`: run, test, record fixtures, change settings, deploy
- `tools/calibrate/README.md`: calibration
- `scripts/setup-accounts.sh`: accounts and secrets wizard (`bash scripts/setup-accounts.sh`)
