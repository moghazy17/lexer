# Implementation Plan: Web feed

**Branch**: `002-web-feed` | **Date**: 2026-12-27 | **Spec**: [spec.md](spec.md)

## Story page address (fixed first)

`https://lexer.news/stories/<Story id>`, for example `https://lexer.news/stories/s_01JG3Q6V8ZK4T0M2R9XW5BHDNE`.

It never changes, and Merged Stories redirect to their survivor. Features 3 and 4 build links with `storyUrl(id)` from `packages/shared`. Recorded in [ADR-0012](../../docs/adr/0012-story-page-url.md).

## Summary

A second Worker, `web`, renders the site with Astro and reads the pipeline's D1 database. Readers get server-rendered pages, two feeds and a sitemap. The Admin gets `/admin`, where Pin, Hide and Merge write to the same database. The pipeline's code doesn't change. Decisions and sources are in [research.md](research.md).

## Technical Context

**Language/Version**: TypeScript 5.x (strict) on the Workers runtime
**Primary Dependencies**: Astro 7 with `@astrojs/cloudflare` 14.4 (research R1), `jose` 6 (sign-in check), `wrangler` 4. No UI framework.
**Storage**: the existing D1 database `lexer`. One migration, `0010_web_feed.sql`. See [data-model.md](data-model.md).
**Testing**: Vitest (pure modules in Node, D1 queries and admin actions in the Workers runtime), Playwright with axe for reader flows
**Target Platform**: Cloudflare Workers, custom domain `lexer.news`, behind Cloudflare Access until launch
**Project Type**: web application in the existing monorepo
**Performance Goals**: main content within 2.5 s on a mid-range phone over 4G; at most 4 D1 queries per reader page
**Constraints**:
- Works without scripts; no cookies for readers; no third-party requests except Cloudflare Web Analytics.
- Hidden Stories gone within 1 minute, so nothing is cached longer than that.
- No new fixed cost. The database is shared with the pipeline, so reads must use indexes.
**Scale/Scope**: 10-25 Published Stories a day (about 9,000 a year), about 15 routes, one Admin

## Constitution Check

*Checked before research and again after design: pass both times.*

| # | Principle | Status | Evidence |
|---|---|---|---|
| I | Shared Language & Recorded Decisions | ✅ Pass | Hot feed and Hot level added to `GLOSSARY.md`. ADR-0012 fixes the Story page address. |
| II | Test-First Domain Logic | ✅ Pass | Addresses, paging, Item labels, Merge rules and feed output are pure modules, written test-first. The publish bar and Hot score stay in the pipeline. |
| III | End-to-End Coverage of Reader Flows | ✅ Pass | Playwright covers feed and filter, Load more, Story page, Archive, and admin Pin, Hide, Merge and refusal. It runs in CI from the first page on, with no live model. |
| IV | Guarded Changes | ✅ Pass | Every delegated diff is reviewed by Claude. Guards run once before the PR. Proof in production waits for step A10. |
| V | Budget Is a Hard Limit | ✅ Pass | No new paid service. The site uses the Workers and D1 allowance already paid for, and Access is free at this size. |
| VI | Permitted Sources Only | ✅ Pass | Pages show Lexer's own summary, Item titles and links. Excerpts are never read by the web Worker, and X text is never shown. |
| VII | Minimal Reader Data | ✅ Pass | No reader data is stored, and no cookies are set at launch. The Admin's email is a secret used only for the sign-in check. |
| VIII | Simplicity on Cloudflare | ✅ Pass | Second of the two allowed deployables. No queue, KV, UI framework or search. |

No violations, so Complexity Tracking is empty.

## Design

### Reading

- `src/store/readerStories.ts` is the only code that reads Stories for readers. One shared condition decides what is visible (FR-001), so a page can't forget it.
- Lists fetch 31 rows to know whether a next page exists.
- Reader responses are cached for 30 seconds at Cloudflare and not in the browser. If D1 fails, the last copy may be served for 30 seconds more. Both together stay within the 1-minute Hide limit (R3).

### Admin

- Cloudflare Access guards `/admin`. The Worker also verifies Access's signed token itself: signature, issuer, the admin application's audience tag, and the Admin's email. If any setting is missing, everyone is refused (R4).
- Before launch, a tester's sign-in is valid for the site but not for `/admin`.
- Actions are plain form posts. A post from another website is refused by its origin.
- Each action and its log entry are one database transaction. A Merge checks every rule and the pipeline's run lock inside that transaction, so a run can't start halfway through (R5).

### Security of the output

- Astro escapes all text. Item links are shown only for `http` and `https`.
- A strict Content Security Policy blocks inline scripts and third-party content.

### Before launch

Access covers the whole site until launch, which also keeps search engines out. Launching means removing that one Access application; `/admin` has its own and stays protected. No code change is needed.

## Project Structure

```text
specs/002-web-feed/
├── spec.md  plan.md  research.md  data-model.md  quickstart.md
├── contracts/routes.md      # addresses, caching, feeds, admin actions
├── contracts/modules.md     # module interfaces
├── checklists/
└── tasks.md                 # next step

packages/shared/src/
├── index.ts                 # package entry
├── types.ts                 # existing
└── storyUrl.ts              # storyPath, storyUrl

apps/pipeline/migrations/0010_web_feed.sql   # the only file added under apps/pipeline

apps/web/
├── astro.config.mjs  wrangler.jsonc  package.json  tsconfig.json
├── vitest.config.ts  playwright.config.ts  README.md
├── src/
│   ├── middleware.ts        # admin check, security and cache headers
│   ├── domain/              # pure: feedPath, itemLabel, mergeRules, bumpTimeline
│   ├── feeds/               # pure: rss, jsonFeed, sitemap
│   ├── store/               # readerStories, adminStories, adminActions
│   ├── admin/access.ts      # token verification
│   ├── components/  layouts/  styles/
│   ├── scripts/loadMore.ts
│   └── pages/
├── scripts/seed.ts          # local Stories only
├── test/                    # Vitest
└── e2e/                     # Playwright
```

**Structure Decision**: `domain/` and `feeds/` must not import from `store/`, `admin/` or the Workers runtime. A lint rule enforces it, as in the pipeline.

## Delegation

| Work | Implementer | Model |
|---|---|---|
| Migration, sign-in check, admin actions, security headers | Codex | `gpt-6.2-sol`, medium |
| Queries, routes, feeds, CI | Cursor | `grok-4.7` |
| Tests, seed data, small modules | OpenCode | `zai-coding-plan/glm-5.4` |
| Pages, components, styles | agy | `gemini-4-neon-medium` |

Claude reviews every diff and runs the affected checks before committing.

## Risks

| Risk | Answer |
|---|---|
| Site reads slow the pipeline, or fail while D1 is overloaded | Indexed queries, 30-second cache, last copy served on errors |
| A Merge breaks a later run | A test Merges, then runs the pipeline's own loading and engine code on the result |
| `lexer.news` still has old Vercel DNS records | Replaced at the first deploy, after your approval |
| The site goes public by mistake | Access applications are created and tested before the domain is connected |
| The pipeline track changes `stories` meanwhile | Merge `main` before the PR; migrations have separate number ranges |
