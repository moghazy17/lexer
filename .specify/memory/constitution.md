<!--
Sync Impact Report (2.2.0, 2027-01-01)
- Version change: 2.1.0 → 2.2.0 (MINOR: what happens to the Relevance check at the Haiku cap)
- Modified principles:
  - V: at the cap, new Stories are not Published until budget is back, except Pinned ones;
    the free check no longer stands in (ADR-0013)
- Added sections: none; removed sections: none
- Templates: ✅ plan-template.md, spec-template.md, tasks-template.md (no change needed)
- Follow-up: none

Sync Impact Report (2.1.0, 2026-12-28)
- Version change: 2.0.0 → 2.1.0 (MINOR: Principles V and VI expanded for the Haiku Relevance check)
- Modified principles:
  - V: the Haiku cap fallback now covers the Relevance check as well as summaries (ADR-0011)
  - VI: the Relevance check may also send the Source name and the link's site and path to the LLM
- Added sections: none; removed sections: none
- Templates: ✅ plan-template.md, spec-template.md, tasks-template.md (no change needed)
- Follow-up: none

Sync Impact Report (2.0.0, 2026-12-25)
- Version change: 1.0.1 → 2.0.0 (MAJOR: Principles IV and VIII redefined)
- Modified principles:
  - III: reader flows match the new feature order; Playwright is the main test tool
    and runs in CI from the web feed onward; the AI-driven `e2e` tool runs locally
  - IV: guards run once per PR instead of once per commit; adapter fixtures come from real
    responses; features are proven in production
  - V: email cap applies to Amazon SES
  - VII: Discord webhook Subscriptions dropped
  - VIII: Amazon SES is the one non-Cloudflare exception (ADR-0010)
- Added sections: none; removed sections: none
- Templates: ✅ tasks-template.md (Playwright named); plan-template.md (no change needed); spec-template.md (none)
- Follow-up: pre-push hook, Playwright in CI and the Security Topic in code (docs/PLAYBOOK.md)

Sync Impact Report (1.0.1, 2026-12-11)
- Version change: 1.0.0 → 1.0.1 (PATCH: email provider named in V, VIII and Delivery changed from
  Amazon SES to Cloudflare Email Service per ADR-0009; no principle added or redefined)
- Templates: no change needed

Sync Impact Report (1.0.0)
- Version change: template → 1.0.0 (first ratification)
- Principles defined: I. Shared Language & Recorded Decisions; II. Test-First Domain Logic;
  III. End-to-End Coverage of Reader Flows; IV. Guarded Changes; V. Budget Is a Hard Limit;
  VI. Permitted Sources Only; VII. Minimal Reader Data; VIII. Simplicity on Cloudflare
- Added sections: Technology & Platform Constraints; Development Workflow & Quality Gates
- Removed sections: none
- Templates:
  ✅ .specify/templates/tasks-template.md (tests mandatory for domain logic and reader flows)
  ✅ .specify/templates/plan-template.md (Constitution Check gates come from this file; no change needed)
  ✅ .specify/templates/spec-template.md (no conflicting constraints)
- Deferred TODOs: none
-->

# Lexer Constitution

## Core Principles

### I. Shared Language & Recorded Decisions

- `GLOSSARY.md` is the single source of domain vocabulary: Source, Item, Story, Topic, Hot score,
  Published, Bump, Digest, Subscription, Channel, Cadence, Watchlist and the rest.
- Specs, plans, tasks, code identifiers and UI copy MUST use these terms and MUST NOT use the
  listed _Avoid_ words.
- A new domain concept MUST be added to the glossary before it appears in a spec.
- Accepted ADRs in `docs/adr/` are binding.
- Any hard-to-reverse, surprising, real-trade-off decision MUST get a new ADR before its
  implementation lands. Contradicting an ADR requires a superseding ADR, not a silent change.

Rationale: stories, items and digests are easy to confuse. One vocabulary keeps specs, code and
agents aligned.

### II. Test-First Domain Logic (NON-NEGOTIABLE)

- These MUST be built test-first (red → green → refactor) with Vitest:
  - Hot score
  - Item-to-Story matching
  - Bump and Story lifetime rules
  - Publish threshold
  - Digest selection
  - Cadence scheduling
  - Budget-cap fallback
- Each of these lives behind a small interface that can be tested without Cloudflare bindings,
  the network or an LLM.
- External systems are mocked only at the system boundary, never internal state.

Rationale: ranking and grouping bugs are silent. Readers just see a worse feed, so tests are the
only early signal.

### III. End-to-End Coverage of Reader Flows

- Every reader-facing flow MUST have an end-to-end test before release, written in Playwright
  (`@playwright/test`):
  - Feed load and filter
  - Story page
  - Email subscribe → confirm → unsubscribe
  - Discord and Telegram posts (asserted on the sent payload)
  - Admin Pin, Hide and Merge
  - Each WebMCP tool
- Exact outcomes MUST be asserted with locators. Agent steps alone are not enough.
- From the web feed onward, CI MUST run the Playwright tests. CI never calls a live model.
- The tester-army `e2e` tool is for complex or fuzzy flows and for `e2e explore`. It runs locally
  before a release and doesn't block a merge.
- A real bug found by `e2e` MUST get a Playwright test with its fix.
- Agent steps run locally on the developer's ChatGPT subscription.

Rationale: the public surface is small but must not break, and CI must stay free.

### IV. Guarded Changes

- Before a PR is opened, and again after later code changes to it:
  - `test-guard` MUST pass on changed test code.
  - `clean-code-guard` MUST pass on changed production code.
  - `docs-guard` MUST pass on changed README or API documentation.
- Type check, lint and unit tests MUST pass before every push.
- Fixtures for an external API MUST come from a real, sanitized response, with the date it was
  recorded. Handwritten responses may only cover error cases.
- A feature is done only when it is proven in production: the deployed feature has run on real data
  and its output was checked.
- Silent catch-all error handling, hard-coded success returns and speculative abstractions are
  rejected.
- Work delegated to another agent (Codex, Cursor, Claude, etc.) MUST have its diff reviewed and
  guarded by the orchestrating session before it lands.

Rationale: most of the code will be AI-written. The guards catch its typical failure modes. Real
fixtures and production checks catch what they can't: the X Source stored nothing for two months
while every task was ticked and every test passed.

### V. Budget Is a Hard Limit

- Recurring cost targets ~$16/month with a ceiling of ~$17 at launch scale.
- Every paid dependency MUST sit behind an enforced cap:
  - Claude Haiku through AI Gateway: $3/month
  - X API: $5/month
  - Amazon SES: monthly send count tracked, sends stopped at a configured limit
- Hitting a cap MUST degrade gracefully, never fail:
  - Summaries: Haiku → Workers AI gemma → Headline and links only
  - Relevance check: Haiku → no new Story is Published until budget is back, except Pinned ones;
    the pipeline keeps collecting (ADR-0013)
  - X: skipped until the next month
- New paid services or plan upgrades require an ADR with a cost estimate.

Rationale: the project only works long-term if it is cheap enough to run indefinitely.

### VI. Permitted Sources Only

- Lexer reads only Sources whose terms allow it, through official APIs or published feeds
  (ADR-0003, ADR-0005, ADR-0006).
- No scraping of HTML pages the owner's terms forbid. No workarounds for IP blocks.
- Every fetch identifies Lexer with an honest User-Agent and stays within published rate limits.
- Story pages show Lexer's own summary and links, never copied article text.
- The LLM reads only titles, excerpts, README and model-card heads, and top comments. The Relevance
  check MAY also send the Source name and the link's site and path; for links to X, only the site,
  because the path holds the author's handle.

Rationale: a public site depends on staying in good standing with its Sources.

### VII. Minimal Reader Data

- A Subscription stores only the email address, chosen Topics and Cadence.
- No accounts and no tracking cookies. Cloudflare Web Analytics only.
- No open or click tracking.
- Email requires double opt-in.
- Unsubscribe is one click (RFC 8058) and deletes the Subscription immediately.
- Reader data MUST NOT be sent to an LLM.

Rationale: readers come here to avoid social-media tracking, so Lexer must not do it either.

### VIII. Simplicity on Cloudflare

- Build the simplest thing that meets the spec (YAGNI).
- Cloudflare primitives come first (ADR-0001). Email goes through Amazon SES (ADR-0010), the only
  non-Cloudflare exception. Another exception needs an ADR.
- Exactly two deployables: `web` and `pipeline`. Adding a third needs a justification in the
  plan's Complexity Tracking table.

Rationale: one person runs this. Every extra moving part costs time and money.

## Technology & Platform Constraints

- **Runtime:**
  - Cloudflare Workers (TypeScript)
  - Cron Triggers on a 3-hour schedule
  - D1
  - Queues for Channel fan-out
  - Workers AI (bge-m3 embeddings, fallback summaries)
  - AI Gateway
  - Cloudflare Access (`/admin`)
  - Turnstile and rate limiting on the Subscription form
- **Web:** Astro on Workers, server-rendered and crawlable (`/page/N` pagination), with RSS and
  JSON feeds. WebMCP is an experiment after launch, not a launch requirement.
- **Summaries:** Claude Haiku 5.5 (ADR-0002), structured JSON output, English only.
- **Delivery:**
  - Lexer's own Discord server and Telegram channels first
  - Then email through Amazon SES with SPF, DKIM, DMARC and List-Unsubscribe headers
  - Digests daily by default, weekly optional, sent at 07:00 UTC
- **Repo:** one repository with `web` and `pipeline` Workers and a shared types package.

## Development Workflow & Quality Gates

1. **Spec Kit phases per feature:**
   specify → clarify → plan → tasks → implement → prove in production. `checklist` and `analyze`
   are added when the feature touches money, reader data, security or migrations.
   Each phase's output is reviewed by a human before the next phase starts.
2. **Expensive, hard-to-reverse decisions** use the debate skills during planning, not during
   implementation:
   - `options-challenge` for ranked alternatives
   - `strategy-debate` for architecture forks
   - `creator-critic` for copy and layout
3. **Implementation:** one task at a time, test-first per Principle II. Delegated tasks follow
   Principle IV.
4. **Gates:**
   - before every push: type check, lint and unit tests
   - before a PR: `test-guard`, `clean-code-guard`, and Playwright when a reader flow changed
5. **Glossary and ADRs** are updated in the same change that alters the domain model or a
   recorded decision.

## Governance

- This constitution overrides conflicting guidance in specs, plans, tasks and agent instructions.
- Amendments are made with `/speckit-constitution` and need a version bump:
  - MAJOR when a principle is removed or redefined
  - MINOR when a principle or section is added
  - PATCH when wording is clarified
- Every plan's Constitution Check MUST list each principle as pass or justified violation.
- Violations go in Complexity Tracking with the simpler alternative that was rejected.

**Version**: 2.2.0 | **Ratified**: 2026-10-24 | **Last Amended**: 2027-01-01
