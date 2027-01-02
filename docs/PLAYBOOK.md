# Lexer playbook

Everything left to build and launch Lexer, in order. Each step says **when** to do it, **where**
to do it, and the exact prompt or command to use.

This file is the source. `docs/playbook.html` is generated from it with `npm run playbook`, and CI
fails if the HTML is out of date. Edit this file, never the HTML. The HTML adds checkboxes (saved
in your browser), copy buttons and a progress bar.

Spec Kit is the backbone. Matt Pocock's skills, the guard skills, the debate skills, e2e and the
delegate skills plug into specific steps. Domain vocabulary is in `GLOSSARY.md`, binding decisions
are in `docs/adr/`, and the rules are in `.specify/memory/constitution.md`.

## Where things stand (2027-01-02)

**You are here:** step A10. Part 1 is live in private; next is PR 2, the summaries.

| Item | State |
|---|---|
| Feature 1: Pipeline core | Deployed; not launched. `publish.bar` = 99 and `publish.live` = 0, so nothing is Published |
| Production runs | Completing since 2026-12-12; 3 died with an expired lease; at least 2 because D1 was overloaded, fixed in step A7 |
| X Source | Works since 2027-01-01. On trial until the end of January (step A4) |
| Choosing Stories | Finds first is live in private since 2027-01-02 (PR #18, ADR-0013, step A10). It replaced the Relevance check settings that A9 tried to calibrate |
| Summaries | Never run in production. In the 2027-01-01 test 47 of 108 failed validation; PR 2 fixes that (step A10) |
| Email provider | Amazon SES (ADR-0010). AWS refused production access on 2026-10-31; ask again before Feature 4 launches (step A5) |
| CI | Runs on GitHub Actions since the repo went public (2026-12-25) |
| Features 2–5 | Feature 2 is live at `lexer.news` behind a sign-in since 2027-01-01 (see Parallel tracks). Order: web feed, own Discord and Telegram, email, WebMCP experiment |

**Who Lexer is for:** tech readers. It is a feed and a notifier for AI, dev tools, open source and
security. Not general tech business, gadgets or science.

### Parallel tracks

Each track has its own worktree, branch and chat. Merge and deploy one track at a time; after each merge, the
other branches merge `origin/main`. Each track has its own migration numbers, so gaps are fine.

| Track | Worktree | Branch | Migrations |
|---|---|---|---|
| 1. Finds first (A10): part 1 merged, PR 2 next | `lexer-relevance` | `feat/haiku-relevance` | 0008, 0009 |
| 2. Web feed (Feature 2): private site live, launch per `specs/002-web-feed/launch.md` | `lexer-web` | `002-web-feed` | 0010–0019 |
| 3. Discord and Telegram (Feature 3): not started. Its spec can start now, because the Story page URLs are final | not created yet | | from 0020 |

This order comes from a review of the repo by Codex, GLM, Grok and Gemini on 2026-12-25, checked by Claude.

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

### A3. Clean up runs that die without an error (done 2026-12-12)

**When:** done · **Where:** PR #4 · **Who:** agy, reviewed by Claude

The hourly watchdog marks any `running` run whose lease has expired as `failed`, with
`stats.error = "lease expired at <stage>"`.

### A4. Prove the X fix (works since 2027-01-01; trial until the end of January)

**When:** judge the trial at the end of January · **Where:** Claude Code · **Who:** Claude checks, you decide

The live API returns `retweet_count`; the adapter expected `repost_count` and rejected every post.
Merge PR #5 before anyone deploys from `main`. After the first January run:

```
Check the X Source in production: run_sources status, new Items, since_id moved for each Watchlist
account, and this month's X spend.
```

The first real run on 2027-01-01 at 00:00 UTC stored 51 Items, advanced `since_id`, and confirmed
$0.255 in charges. The ledger reconciled the confirmed charges and kept one $0.025 estimate.
One account's read returned no posts data in every run. PR #14 names the account and releases
the estimate when X explicitly rejects the read. That account was `xai`, which moved to `SpaceXSI`
(PR #19); since 2027-01-02 15:00 UTC every account reads without an error.

Two changes make the trial fair:

- Trim the Watchlist to 14 accounts (done 2026-12-28). OpenAI, GoogleDeepMind, huggingface, GitHub and
  Cloudflare already reach Lexer through free RSS feeds, and CohereAI never resolved to a user id. At the end
  of January, also judge AWSCloud, nvidia and databricks, which may post mostly marketing.
- Use the first link that doesn't point to x.com or twitter.com (done 2026-12-27). The adapter took the
  first link of any kind, which can be the post's own photo.

X is on trial for January. At the end of the month, count the good Stories only X found. If there
are almost none, disable it and save $5 a month.

### A5. Amazon SES approval

**When:** once `lexer.news` is public and Feature 4 works in the SES sandbox · **Where:** AWS console · **Who:** Claude drafts, you send

AWS refused production access on 2026-10-31 without giving a reason. SES stays the choice because it is the
cheapest (ADR-0010). Only launching Feature 4 needs it.

1. Have ready: the public site, a privacy page, a sign-up form with double opt-in, a sample Digest, one-click
   unsubscribe, bounce and complaint handling, and a small expected volume.
2. Read AWS's current page on moving out of the SES sandbox.
3. Reply on the same support case.

If AWS refuses again, the fallback is Resend. First ask them in writing whether opt-in Digests may use their
normal email API.

### A6. Repair the calibration tool (done 2026-12-25)

**When:** done · **Where:** own PR · **Who:** Claude, test-first

The replay lost every publish date, never closed a Story and ignored runs that failed after matching.
It now starts from the Stories production had on a date and replays each run from there.
`npm run calibrate -- --check` compares it with production: grouping, closed Stories, the Relevance
check and Hot scores all matched for 2026-12-13 to 2026-12-25.

### A7. Alerts, outside monitor and pre-push check (live 2026-12-26)

**When:** after A6 · **Where:** branch `feat/a7-alerts` · **Who:** Cursor, Codex and GLM, reviewed by Claude

Live:

1. Every failed run raises an Admin alert, including an expired lease. A stalled pipeline repeats its
   alert every 9 hours.
2. An alert when a paid Source spends money and stores 0 new Items.
3. A ping to an outside monitor after each completed run (every 3 hours, 1 hour of grace). To change its
   URL, from `apps/pipeline`:

   ```
   ! npx wrangler secret put HEARTBEAT_URL
   ```

4. The dead runs: the Worker's logs for 2026-12-21 09:00 and 12-22 15:00 say "D1 DB is overloaded. Too
   many resources consumed within a 10 second window". Saving the failure was refused too, so the runs
   looked like silent deaths. The match stage now needs about 63% less database time (0.98 s against
   2.66 s on the export, in local SQLite) and decodes vectors page by page. Saving a failure is retried
   once after 11 seconds, and `stats.stageMs` records how long every stage took. The logs for the
   2026-12-14 run had expired, so its cause is unknown.
5. The estimated cost is in the ledger before each paid call. Known charges replace the estimate, and unknown outcomes keep it.
6. A pre-push hook: type check, lint, fast domain tests.
8. Tracked GitHub repos load four at a time.
9. CI runs again, since the repo is public.

7. Real, sanitized fixtures for the free Sources, next to the handwritten ones that cover edge cases.

Still open: record the X fixture. It costs about $0.025, so it needs your yes.

### A8. Match the scope: the Security Topic and stable baselines (live 2026-12-27)

**When:** after A6 · **Where:** branch `feat/a8-scope` · **Who:** Gemini, reviewed by Claude

Live:

- A balanced set of 89 relevance examples was tried and dropped: on the A9 labels it was no better than
  the old one. The old examples stay until a model check replaces them.
- `Security` is a Topic in the types, summary schema, prompt and D1 (migration 0006).
- Hot score baselines shrink towards `hot.defaults`, not the previous run's baseline.

### A9. Label and calibrate (closed 2027-01-01, replaced by A10)

**When:** after A6 and A8 · **Where:** Claude Code + `specs/001-pipeline-core/launch.md` · **Who:** Claude prepares, you decide labels

1. **Export** the data:

   ```
   ! npx wrangler d1 export lexer --remote --output=tools/calibrate/data/dump.sql
   ```

2. **Label** 100+ real Items from after 2026-12-12, including boundary pairs:

   ```
   Help me label 100+ Items from tools/calibrate/data/dump.sql into tools/calibrate/labels.jsonl
   per tools/calibrate/README.md. Show me boundary pairs first; I decide each label.
   ```

3. **Run calibration** and pick settings that miss no target. Run it with `--check` first:

   ```
   ! npm run calibrate -- --labels tools/calibrate/labels.jsonl
   ```

4. **Apply** everything except `publish.bar` with
   `wrangler d1 execute lexer --remote --command "update settings ..."`. The bar stays at 99 until
   A10 passes.

**Result (2026-12-25), 316 labels (176 on-topic, 140 off-topic).** No setting meets every target, so none was
applied. Matching passes (F1 98.6% at the current settings), but many labelled groups came from pairs the
pipeline had already joined, so read that as an upper bound. The Relevance check fails SC-007a:

| Check | Off-topic rejected | On-topic lost |
|---|---|---|
| Target (SC-007a) | 90% | 5% |
| Old examples, threshold 0 (production today) | 40.7% | 1.1% |
| 89 new examples (dropped), threshold -0.02 | 39.3% | 5.7% |
| Claude Haiku, title, link and excerpt, held-out halves | 73-75% | 2% |

The new examples are no better than the old ones. Testing Gemini Decision 2 was skipped (2026-12-25).

**Haiku Relevance check (live since 2026-12-28, ADR-0011).** It asks whether a Story is about tech. On
2027-01-01 the Admin labelled 120 Stories and said the real question is another one: would a developer save
and use this? ADR-0013 and step A10 replace the check's question and its target. The Admin labels no more.

Scope rules for labels: AI company funding, policy and lawsuits are on-topic, gossip isn't; opinion posts
about AI aren't; maths, retro computing and hardware hobby posts aren't, unless they are about software or
AI; privacy and internet law are.

New match
settings only affect new Items: existing Stories stay as they are and stay unpublished.

### A10. Finds first, in private

**When:** after A9 · **Where:** Track 1, `specs/001-pipeline-core/tasks.md` T101–T131 · **Who:** delegates build, Claude reviews, you say yes to each production step

1. **PR 1 (live in private since 2027-01-02, PR #18):** Haiku sorts Stories into Finds, Big news and neither. A Safety check stops fake GitHub repos.
   Lexer selects up to 20 Finds and 3 Big news a day. `publish.live` is 0, so nothing is Published.
   The first run checked 40 Stories and selected 6 Finds: 2 good, 2 unsure, 1 weak and 1 wrong. That is too
   few to tune on; the private week judges quality. 821 Stories still waited for a check, up to 2.5 days of runs.
2. **PR 2 (next, T119–T126):** summaries that say what a Find is, what you can do with it and how to start, with capped retries.
3. **A private week:** Lexer selects and writes as if live. Claude and a model from another company review
   every selected Story (SC-007b, SC-008a), and the Safety check is tested on 100 new repos (SC-007c).
4. **You look at one day's list** and say yes or no. Then `publish.live` becomes 1.

---

## Phase B: Features 2–5

A feature is done when it works in production on real data, not when its tasks are ticked.

Run the full cycle (Phase C, steps 1–12) once for each feature, in this order. Use a fresh Claude
Code session for each feature, and run steps 1–7 in one unbroken context.

### Feature 2: Web feed

**Merged 2026-12-29** (PR #13); steps 1 to 10 are done, and the private site is live since
2027-01-01. Next: the open private-site checks in `specs/002-web-feed/launch.md` (mail
and a tester). Step 11 waits for A10, because nothing is Published yet.

Story pages live at `https://lexer.news/stories/<Story id>` forever (ADR-0012). Features 3 and 4 build every
link with `storyUrl(id)` from `packages/shared`.

**When:** after Phase A · **Where:** new Claude Code session in this repo · **Who:** Claude, you answer clarifications

Step 1 prompt:

```
/speckit-specify Feature 2 "Web feed" for Lexer. Use GLOSSARY.md terms exactly and respect
docs/adr/*. Build on the Published Stories from Feature 1. Home page shows the Hot feed (sorted
by Hot score, Hot Stories get a badge) with a Latest tab and Topic chips (Models, Tools, Repos,
Security, Industry). Pagination is a "Load more" button backed by crawlable /page/N URLs. Each
Story has a Story page with its Headline, summary, Topic, every Item's link and its Bump timeline,
plus a "previously" link when a Story replaced an older one. The Archive lets readers browse every
Story by date and Topic. Also: an RSS feed, a JSON feed, sitemap, robots.txt, an /about page (the
fetch User-Agent links to it) and a privacy page. Admin page at /admin, behind Cloudflare Access,
lets the Admin Pin, Hide and Merge Stories. Server-rendered Astro on Workers, English only, no
tracking cookies (Cloudflare Web Analytics only), never show copied article text. Out of scope:
search, email, Channels, WebMCP.
```

Extra for this feature: two test tools, each with its own job.

| | Playwright | e2e |
|---|---|---|
| Used for | Every reader flow | Complex or fuzzy flows, and `e2e explore` |
| Runs | In CI on every PR, plus a small live check after each deploy | On your PC, before a release |
| Model | None | `gpt-6-luna` through your ChatGPT plan |
| Blocks a merge | Yes | No; it reports bugs to check |

Reader-flow tests (step 8):

```
Add @playwright/test and write tests/feed.spec.ts covering the Hot feed, Topic chip filtering, Load more
and /page/2, a Story page with its Item links, and /admin refusing strangers. Use locator
assertions on the outcome. Run the suite in CI, with the app started by Playwright's webServer.
```

Write the first test with the first page, and run the suite in CI from then on. After each deploy,
run one small check against the live site.

Before a release, let the AI look for bugs. `e2e.config.ts` already points at Astro dev's port 4321:

```
! npx e2e explore "Browse Lexer like a first-time tech reader: filter by Topic, open Stories, load more, and report anything broken or confusing"
```

When it finds a real bug, fix it and add a Playwright test so it can't come back.

**Before the public launch:** give about 10 tech readers a private version for a week. Ask what was
useful, what was missing, and whether they came back.

### Feature 3: Lexer's own Discord and Telegram

**When:** after Feature 2 is live · **Where:** new Claude Code session · **Who:** Claude, you answer clarifications

Step 1 prompt:

```
/speckit-specify Feature 3 "Discord & Telegram Channels" for Lexer. Use GLOSSARY.md terms exactly
and respect docs/adr/*. Lexer posts to its own Channels only. Daily Digest: the top 10 Stories
from the last 24h, grouped by Topic, skipping empty Topics, each with Headline, 1-2 line summary
and a link to the Story page, posted at 07:00 UTC to Discord #daily-digest and Telegram
@lexer_daily. Weekly Digest: the last 7 days, Mondays at 07:00 UTC, to @lexer_weekly. Big Story
alert: one Story posted to Discord and Telegram as soon as its Hot score passes a separate, much
higher bar; at most 3 a day, never the same Story twice. Fan out through Queues so one failing
Channel never blocks another, and never post the same Digest twice after a retry. Build Digest
selection as a pure module that email reuses later. Out of scope: reader-pasted webhooks,
per-reader Topics or Cadence, Telegram bot chats, email.
```

### Feature 4: Email Digest

**When:** after Feature 3 is live; build and test in the SES sandbox, then ask AWS (step A5) before launch · **Where:** new Claude Code session · **Who:** Claude, you answer clarifications

Step 1 prompt:

```
/speckit-specify Feature 4 "Email Digest" for Lexer. Use GLOSSARY.md terms exactly and respect
docs/adr/* (Amazon SES per ADR-0010). Readers create a Subscription with no account: email
address, chosen Topics, Cadence daily (default) or weekly. The sign-up form is protected by
Turnstile and rate limits. Double opt-in: nothing is sent until the confirmation link is clicked.
Reuse Feature 3's Digest selection and send times, filtered by the reader's Topics and fanned out
through Queues. Emails go through the SES HTTPS API from a Worker, with HTML and plain-text parts.
Every email carries RFC 8058 one-click unsubscribe headers (List-Unsubscribe with an HTTPS URL,
List-Unsubscribe-Post) plus a visible link; unsubscribing deletes the Subscription immediately. An
SES configuration set publishes bounces and complaints to SNS; a Worker verifies the SNS signature
and deletes the Subscription on a hard bounce or complaint. Sending pauses if bounce or complaint
rates rise. A monthly send counter in D1 stops sending at a configured limit (Constitution V), and
a throttled send is retried later, never dropped silently. Store only the email address, Topics
and Cadence; no open or click tracking; reader data never goes to an LLM. Out of scope:
per-timezone sending, accounts.
```

Before this feature stores reader data, set up D1 backups and delete old observations, Star
snapshots and baselines on a schedule.

Extra for this feature, at step 3 (Plan):

```
/creator-critic Log File: digest-layout. Brief: Design the daily Digest email for Lexer: top 10
Stories grouped by Topic, Headline + 2-line summary + link to the Story page, one-click
unsubscribe. Constraints: plain-text-friendly, no tracking, renders in Gmail dark mode.
```

```
/research Amazon SES v2 API from a Cloudflare Worker: request signing, sending quotas and
throttling errors, custom List-Unsubscribe headers, configuration sets with SNS bounce and
complaint payloads, and SNS signature verification. Cite docs.aws.amazon.com.
```

### Feature 5: WebMCP experiment

**When:** after Feature 3 is live; optional · **Where:** new Claude Code session · **Who:** Claude, you decide if it's worth it

WebMCP is still a browser trial and its API has moved from `navigator` to `document`. Check the
current status first, and stop if browsers dropped it.

```
/research Current WebMCP status: supported browsers, trial end date, and the current API location
and shape. Cite the specification and developer.chrome.com.
```

Then the step 1 prompt:

```
/speckit-specify Feature 5 "WebMCP tools" for Lexer. Use GLOSSARY.md terms exactly and respect
docs/adr/*. Expose two read-only tools through the current WebMCP API: get_hot_stories (optional
Topic filter) and get_story (Headline, summary, Topic, Item links, Bump timeline). They are a thin
layer over the JSON feed from Feature 2 and return only Published Stories, never hidden ones. The
site works the same without WebMCP. Out of scope: write tools, email sign-up, search,
authentication.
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
3h, D1, Queues, Workers AI bge-m3, AI Gateway → Claude Haiku 5.5, Amazon SES,
Vitest. Design the feature's domain logic as deep modules with small interfaces that can be
tested without bindings or network. Fill the Constitution Check for all 8 principles.
```

Run a debate only for a decision that is expensive or hard to reverse:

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

### Step 4: Checklist (risky features only)

**When:** after plan, if the feature touches money, reader data, security or migrations · **Where:** same session · **Who:** Claude, you tick

```
/speckit-checklist Requirements quality for: budget caps and fallbacks, failure handling,
privacy (Constitution VII), and Source terms compliance (Constitution VI).
```

### Step 5: Tasks

**When:** after plan, or after the checklist · **Where:** same session · **Who:** Claude

```
/speckit-tasks Mark each task with a delegation lane: [risky], [feature], [ui], or [mechanical].
Domain-logic tasks start with a failing Vitest test. Reader-flow tasks include a Playwright test task.
```

### Step 6: Analyze (risky features only)

**When:** after tasks, for the same features as step 4 · **Where:** same session · **Who:** Claude, you approve fixes

```
/speckit-analyze
```

Fix every CRITICAL or HIGH finding before writing any code.

### Step 7: Phase boundary

**When:** after tasks, or after analyze is clean · **Where:** same session · **Who:** you

Commit the spec artifacts. Then choose: `/clear` if tasks.md is self-contained (usual), or
`/compact` if the session still holds useful context that isn't written down.

### Step 8: Implement, one task at a time

**When:** after step 7, task by task · **Where:** Claude Code; delegates run Codex or Antigravity · **Who:** Claude or a delegate, Claude reviews

Don't run all of `/speckit-implement` blindly. Work through tasks.md task by task, routed by lane.

A [risky] task with domain logic, done here test-first:

```
Implement T012 from specs/NNN-feature/tasks.md using /tdd. One red-green slice at a time.
Mock only at system boundaries (D1, fetch, AI Gateway, SES). Use real recorded API responses.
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

### Step 9: Checks and guards

**When:** checks before every push, guards once before the PR · **Where:** same session · **Who:** Claude

Before every push (the pre-push hook runs type check, lint and the domain tests):

```
! npm run typecheck && npm run lint && npm test
```

Before opening the PR, and again if its code changes later:

```
Use test-guard and clean-code-guard on the full diff against main. If a README or API doc changed,
use docs-guard on it too. Run the Playwright tests if a reader flow changed.
```

### Step 10: Review and PR

**When:** end of each feature · **Where:** same session, then GitHub · **Who:** Claude reviews, you merge

```
/code-review against main
```

Then type `/ship` to push and open the PR. Merge when CI passes. CI never calls a live model.

### Step 11: Prove it in production

**When:** right after merge and deploy · **Where:** same session · **Who:** Claude checks, you confirm

```
Prove this feature works in production on real data: wait for a real run or request, check the
stored rows and the output a reader sees, check spend, and check that a failure raises an alert.
Report the evidence. The feature isn't done until this passes.
```

### Step 12: Retro

**When:** after step 11, before clearing the session · **Where:** same session · **Who:** Claude, you decide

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
| Debate skills (`strategy-debate`, `options-challenge`, `creator-critic`) | Claude + Codex | Step 3, expensive or hard-to-reverse decisions only |
| `/wizard` (Matt) | You, in a terminal | Accounts, secrets, DNS, console procedures |
| `/tdd` (Matt) | Claude, or a delegate | Step 8, all domain logic |
| `codex-delegate` / `agy-delegate` | Codex / Antigravity | Step 8, well-specified tasks |
| Playwright | Claude, CI | Step 8, every reader flow; runs on every PR |
| `e2e` skill, e2e MCP, `e2e explore` | Claude, on your PC | Complex flows, checking a change in the running app, bug hunting before a release |
| `test-guard`, `clean-code-guard`, `docs-guard` | Claude, Codex, Antigravity | Step 9, once per PR |
| `/code-review` (Matt) | Claude | Step 10, end of each feature |
| `/ship`, `/pr` | Claude | Step 10, push and PR body |
| `/retro` (Matt) | Claude | Step 12, after each feature |
| `/diagnosing-bugs` (Matt) | Claude | Whenever something breaks in a way that's hard to explain |
| `/improve-codebase-architecture` (Matt) | Claude | Between features, as upkeep |
| `/wait-what` (Matt) | Claude | Any time an answer was unclear |

Not used: Matt's `/to-spec`, `/to-tickets`, `/implement-spec` and `/triage`. Spec Kit's
specify, tasks and implement steps already do that job.

### Delegation lanes

`~/.config/delegate-skills/config.json` maps each kind of work to an implementer. All lanes run at
medium effort. Models checked with each CLI's own list on 2026-12-27.

| Lane | Implementer | Model | Use for |
|---|---|---|---|
| risky | Codex | gpt-6.2-sol | Hot score, Story matching, budget caps, migrations, admin access, unsubscribe/privacy, bounce handling |
| feature | Cursor | grok-4.7 | Source adapters, D1 queries, routes, Queues consumers, Discord/Telegram senders, CI |
| tests | OpenCode | zai-coding-plan/glm-5.4 | Tests, sample data and small pure modules. Slow on long files, and has a 5-hour limit |
| ui | agy | gemini-4-neon-medium | Astro pages and components, Digest email layout |
| fallback | agy or Cursor | as above | A lane whose implementer is out of quota (never for risky without Claude's extra review) |

Learned while building the web feed:

- agy hangs when it leaves a server running. Forbid background processes in its brief; Claude checks pages in a browser.
- Give each delegate its own files, and commit one result at a time. Up to four worked side by side in one worktree.
- After another track merges, merge `origin/main` before the final review and rerun the tests that use its code.

Why these agy models: Neon is Google's balanced tier and scores highest of the Gemini 4 models on
coding-agent benchmarks, with stronger secure-code results than Carbon. Hydrogen is the fast
tier, fine for mechanical work. Carbon is meant for long, deep tasks and isn't needed for Lexer's
small, well-specified tasks. agy also offers Claude Opus/Sonnet 5.5, but those share a separate
quota; check `agy usage` before relying on them.

Rule: Claude reviews every delegated diff and runs the checks before it lands; the guards run on the whole PR (Constitution IV).

### Other run-books

- `specs/001-pipeline-core/launch.md`: launch checklist for the pipeline
- `apps/pipeline/README.md`: run, test, record fixtures, change settings, deploy
- `tools/calibrate/README.md`: calibration
- `scripts/setup-accounts.sh`: accounts and secrets wizard (`bash scripts/setup-accounts.sh`)
