# Lexer build workflow

How Lexer goes from idea to shipped. For each step: which tool to use and what prompt to give.

Spec Kit is the backbone. Matt Pocock's skills, the guard skills, the debate skills, e2e and the
delegate skills plug into specific steps. Domain vocabulary is in `GLOSSARY.md`, binding decisions
are in `docs/adr/`, and the rules are in `.specify/memory/constitution.md`.

## Tools at a glance

| Tool | Where it runs | Used in |
|---|---|---|
| Spec Kit `/speckit-*` | Claude | Every feature, steps 1–7 |
| `/grill-with-docs` (Matt) | Claude | Done for v1. Reuse when a new big idea appears |
| `/domain-modeling` (Matt) | Claude | Any step where a term is new or fuzzy |
| `/prototype` + `/handoff` (Matt) | Claude | Step 3, when a question needs running code to answer |
| `/codebase-design` (Matt) | Claude | Step 3, designing module interfaces and seams |
| `/research` (Matt) | Claude, background | Step 3, API and docs facts |
| Debate skills (`strategy-debate`, `options-challenge`, `creator-critic`) | Claude + Codex | Step 3, decisions with real uncertainty |
| `/wizard` (Matt) | You, in a terminal | Step 0 and before deploys: accounts, secrets, DNS |
| `/tdd` (Matt) | Claude, or a delegate | Step 8, all domain logic |
| `codex-delegate` / `agy-delegate` | Codex / Antigravity | Step 8, well-specified tasks |
| `e2e` skill + e2e MCP | Claude | Step 8, reader flows; checking a change in the running app |
| `test-guard`, `clean-code-guard`, `docs-guard` | Claude, Codex, Antigravity | Step 9, before every commit |
| `/code-review` (Matt) | Claude | Step 10, end of each feature |
| `/pr` (Matt) | Claude | Step 10, PR body |
| `/retro` (Matt) | Claude | Step 11, after each feature |
| `/diagnosing-bugs` (Matt) | Claude | Whenever something breaks in a way that's hard to explain |
| `/improve-codebase-architecture` (Matt) | Claude | Between features, as upkeep |
| `/wait-what` (Matt) | Claude | Any time an answer was unclear |
| WebMCP | Product feature | Feature 5: built in step 8, tested with e2e |

Not used: Matt's `/to-spec`, `/to-tickets`, `/implement-spec` and `/triage`. Spec Kit's
specify, tasks and implement steps already do that job, and running both would duplicate the
paperwork.

## Delegation lanes (already configured)

`~/.config/delegate-skills/config.json` already maps each kind of work to an implementer. All
lanes run at medium effort.

| Lane | Implementer | Model | Use for |
|---|---|---|---|
| risky | Codex | gpt-6.1-sol | Hot score, Story matching, budget-cap fallback, unsubscribe/privacy, SES signing, auth |
| feature | Codex | gpt-6.1-terra | Source adapters, D1 queries, Queues consumers, Discord/Telegram senders |
| ui | agy | gemini-4-argon-medium | Astro pages and components, Digest email layout |
| mechanical | agy | gemini-3.8-flash-medium | Renames, wiring config, applying a pattern that already exists |

Rule: Claude reviews every delegated diff and runs the guards before it lands (Constitution IV).

## v1 features (one Spec Kit cycle each, in this order)

1. **Pipeline core**: Sources → Items → Stories, Hot score, Published threshold, summaries,
   budget-cap fallback, failure alerts
2. **Web feed**: Hot/Latest feed, Topic chips, Story page, Archive, Admin (Pin/Hide/Merge)
3. **Email Digest**: Subscription, double opt-in, Cadence, SES, one-click unsubscribe
4. **Discord & Telegram Channels**: webhook Subscription, public Telegram channels
5. **WebMCP tools**: `get_hot_stories`, `list_stories`, `get_story`, `subscribe_email`

---

## Step 0: One-time setup (before feature 1)

1. **Configure Matt's skills for this repo** (issue tracker, doc layout):

   ```
   /setup-matt-pocock-skills
   ```

   Answer: local markdown tracker, GLOSSARY.md at root, ADRs in docs/adr.

2. **Accounts and secrets** with a wizard:

   ```
   /wizard Set up Lexer's external accounts and secrets: Cloudflare (Workers Paid, D1, Queues,
   AI Gateway with $3 cap, Access for /admin, Turnstile), lexer.news DNS, Amazon SES (domain
   verification, DKIM, SPF, DMARC, production access request), Anthropic API key, X API key
   with $5 spend limit, Hugging Face token, GitHub token, private Admin Discord webhook,
   Telegram bot + daily/weekly channels. Write values to .dev.vars and wrangler secrets.
   ```

3. **e2e login** (once):

   ```
   ! npx e2e login openai
   ```

   Then fix `e2e.config.ts`: `APP_URL` defaults to port 3000, but Astro dev runs on 4321.

---

## The per-feature cycle

Use a fresh session for each feature, and run steps 1–7 in one unbroken context. `/speckit-specify`
creates the feature branch automatically.

### Step 1: Specify

Tool: `/speckit-specify`

```
/speckit-specify Feature 1 "Pipeline core" for Lexer. Use GLOSSARY.md terms exactly and respect
docs/adr/*. Every 3 hours, fetch Items from the v1 Sources (Hacker News, Hugging Face trending
models + daily papers, lab RSS feeds, X Watchlist via official API, GitHub Search API with star
snapshots). Group Items into Stories (same link/repo/model, else embedding similarity within 72h),
compute Hot score (velocity relative to the Source's normal level, how many Sources mention it,
recency decay, Pin override), mark Stories Published above a minimum Hot score, summarize
Published Stories with Haiku (Headline, 2-sentence summary, Topic, key names) and re-summarize
only when 2+ new Sources join, apply Bump and 7-day Story lifetime rules, degrade on budget caps,
alert the Admin after 3 consecutive Source failures. Out of scope: website, Digests, Channels.
```

**Feature 2: Web feed**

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

**Feature 3: Email Digest**

```
/speckit-specify Feature 3 "Email Digest" for Lexer. Use GLOSSARY.md terms exactly and respect
docs/adr/* (SES per ADR-0004). Readers create an email Subscription with no account: email
address, chosen Topics, Cadence daily (default) or weekly. The sign-up form is protected by
Turnstile and rate limits. Double opt-in: nothing is sent until the confirmation link is
clicked. The Digest holds the top 10 Stories from the last 24h (last 7 days for weekly),
grouped by Topic, skipping empty Topics, each with Headline, 1–2 line summary and a link to the
Story page. Daily sends at 07:00 UTC, weekly on Mondays at 07:00 UTC, fanned out through Queues.
Every email carries RFC 8058 one-click unsubscribe headers plus a visible link; unsubscribing
deletes the Subscription immediately. As promised to AWS: an SES configuration set sends bounce
and complaint events through SNS to a Worker that deletes the Subscription on a hard bounce or
complaint, and sending pauses automatically if bounce or complaint rates rise. Store only the
email address, Topics and Cadence; no open or click tracking; reader data never goes to an LLM.
Out of scope: Discord, Telegram, per-timezone sending, accounts.
```

**Feature 4: Discord & Telegram Channels**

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

**Feature 5: WebMCP tools**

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

### Step 2: Clarify

Tool: `/speckit-clarify`

```
/speckit-clarify
```

If a gap turns out to be a real design question rather than a missing detail, run
`/grill-with-docs` on just that gap. New terms go into `GLOSSARY.md`.

### Step 3: Plan

Tool: `/speckit-plan`. Debate skills, `/codebase-design`, `/research` and `/prototype` feed into it.

```
/speckit-plan Stack per constitution: TypeScript, Cloudflare Workers (web + pipeline), Cron every
3h, D1, Queues, Workers AI bge-m3, AI Gateway → Claude Haiku 5.5, Vitest. Design Hot score,
Story matching and Digest selection as deep modules with small interfaces that can be tested
without bindings or network. Fill the Constitution Check for all 8 principles.
```

When the plan reaches a real fork, run a debate before deciding:

```
/options-challenge Log File: hot-score. Decision Brief: Choose the Hot score formula for Lexer
Stories. Options: (A) per-Source z-score of velocity + log(Source count) × exponential decay,
(B) HN-style gravity formula on normalized points, (C) rank-fusion of per-Source ranks with decay.
Constraints: Sources have very different scales (HN points, GitHub stars, HF likes); must be
explainable and testable; runs every 3h.
```

```
/strategy-debate Finalizer: Claude. Log File: clustering-store. Topic: Store embeddings for
Item→Story matching in D1 (brute-force cosine over a 72h window) or Cloudflare Vectorize?
Constraints: ~a few hundred new Items per run, $16/month budget, two Workers, simplicity
principle.
```

```
/creator-critic Log File: digest-layout. Brief: Design the daily Digest email for Lexer: top 10
Stories grouped by Topic, Headline + 2-line summary + link to the Story page, one-click
unsubscribe. Constraints: plain-text-friendly, no tracking, renders in Gmail dark mode.
```

Interface design for a module:

```
/codebase-design Design the interface for the HotScore and StoryMatcher modules from plan.md.
```

Facts the plan needs (runs in the background):

```
/research Current Cloudflare Workers Cron + Queues limits and D1 row/size limits relevant to plan.md.
```

When a question needs running code to answer (e.g. "does bge-m3 similarity actually group
these 50 real Items correctly?"):

```
/handoff Prototype: test bge-m3 cosine thresholds for Item→Story matching on real HN/HF data.
```

Then, in the new session:

```
/prototype <the question>
```

Finally, `/handoff` the result back and cite it in `plan.md`. A big decision gets an ADR through
`/domain-modeling`.

### Step 4: Checklist

Tool: `/speckit-checklist`

```
/speckit-checklist Requirements quality for: budget caps and fallbacks, Source failure handling,
privacy (Constitution VII), and Source terms compliance (Constitution VI).
```

### Step 5: Tasks

Tool: `/speckit-tasks`

```
/speckit-tasks Mark each task with a delegation lane: [risky], [feature], [ui], or [mechanical].
Domain-logic tasks start with a failing Vitest test. Reader-flow tasks include an e2e test task.
```

### Step 6: Analyze

Tool: `/speckit-analyze`

```
/speckit-analyze
```

Fix every CRITICAL or HIGH finding before writing any code.

### Step 7: Phase boundary

Commit the spec artifacts. Then choose: `/clear` if tasks.md is self-contained (usual), or
`/compact` if the session still holds useful context that isn't written down.

### Step 8: Implement, one task at a time

Don't run all of `/speckit-implement` blindly. Work through tasks.md task by task, routed by lane.

**A [risky] task with domain logic, done here test-first:**

```
Implement T012 from specs/001-pipeline-core/tasks.md using /tdd. One red-green slice at a time.
Mock only at system boundaries (D1, fetch, AI Gateway).
```

**A [feature] task, delegated to Codex:**

```
/codex-delegate Lane: feature. Implement T020 from specs/001-pipeline-core/tasks.md (Hacker News
Source adapter). Read GLOSSARY.md, the constitution and plan.md first. Write tests first. Then I
review the diff.
```

**A [ui] or [mechanical] task, delegated to Antigravity:**

```
/agy-delegate Lane: ui. Implement T041 from specs/002-web-feed/tasks.md (Story page in Astro).
Use GLOSSARY.md terms in UI copy. Server-rendered, crawlable.
```

**Reader flows, tested with e2e:**

```
Use the e2e skill: write tests/feed.e2e.ts covering the Hot feed, Topic chip filtering and
/page/2 pagination, with locator assertions on the outcome. Agent steps only where the UI is fuzzy.
```

Check a change in the running app through the e2e MCP:

```
Use the e2e MCP to open http://localhost:4321/stories/<id>, take a screenshot, and check the
Story page shows Headline, Topic, all source links and the Bump timeline.
```

**WebMCP (feature 5):** build the tools in step 8, then:

```
Use the e2e skill: write tests/webmcp.e2e.ts that calls each navigator.modelContext tool
(get_hot_stories, list_stories, get_story, subscribe_email) and asserts the returned JSON.
```

### Step 9: Guards before every commit

```
Use test-guard on the tests changed in this task.
Use clean-code-guard on the production diff for this task.
```

If a README or API doc changed:

```
Use docs-guard on the changed docs.
```

Then type check, unit tests, e2e if a reader flow changed, and commit.

### Step 10: Review and PR (end of feature)

```
/code-review against main
```

`/pr` is picked up automatically when the PR body is written. Merge when CI passes. CI runs
model-free e2e tests and replays only.

### Step 11: Retro

In the same session, before clearing:

```
/retro
```

Turn mechanical mistakes into checks (lint rules, hooks) and judgement calls into coding
standards. Then start the next feature at step 1.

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
