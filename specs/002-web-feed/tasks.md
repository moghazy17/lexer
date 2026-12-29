# Tasks: Web feed

**Input**: `specs/002-web-feed/`: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/)

**Tests**: domain logic starts with a failing Vitest test (Constitution II). Each reader flow has a Playwright test (Constitution III).

**Format**: `[ID] [P?] [Story?] [lane] Description`. `[P]` means it can run beside its neighbours: other files, no unfinished dependency.

| Lane | Skill | Model |
|---|---|---|
| [risky] | codex-delegate | `gpt-6.2-sol`, medium |
| [feature] | cursor-delegate | `grok-4.7` |
| [tests] | opencode-delegate | `zai-coding-plan/glm-5.4` |
| [ui] | agy-delegate | `gemini-4-neon-medium` |
| [claude] | - | orchestrator: checks, documents, steps with the Admin |

**For every task**: read `GLOSSARY.md`, `AGENTS.md`, `plan.md` and the contract it names. Change nothing under `apps/pipeline` except the file T004 names. Claude reviews the diff and runs the affected checks before committing.

---

## Phase 1: Setup

- [x] T001 [feature] Create the `apps/web` workspace: `package.json` (`@lexer/web`; scripts `dev`, `build`, `test`, `test:e2e`, `typecheck` with `astro check`, `seed:local`), `astro.config.mjs` (server output, Astro 7, `@astrojs/cloudflare` `~14.4`, `session: false`, no inlined scripts or styles, `site: https://lexer.news`), `wrangler.jsonc` (name `lexer-web`, `workers_dev` and `preview_urls` false, D1 binding `DB` with `migrations_dir` `../pipeline/migrations`, Workers Cache on, observability on, no custom domain yet), `tsconfig.json`, and a placeholder `src/pages/index.astro` that builds. Add the project to the root `tsconfig.json`
- [x] T002 [feature] Add `apps/web/vitest.config.ts` with a Node project (`test/domain`, `test/feeds`, `test/scripts`) and a Workers project (`test/store`, `test/admin`) that applies every migration from `apps/pipeline/migrations`, and rules in `eslint.config.js` that stop `src/domain` and `src/feeds` importing from `store/`, `admin/` or `cloudflare:*`

---

## Phase 2: Foundational (blocks every user story)

- [x] T003 [P] [tests] Test-first: `storyPath` and `storyUrl` in `packages/shared/src/storyUrl.ts`, exported from the package, tests in `apps/web/test/domain/storyUrl.test.ts` (ADR-0012)
- [x] T004 [P] [risky] Write `apps/pipeline/migrations/0010_web_feed.sql` per `data-model.md` (table `admin_actions`, setting `hot.badge`, two partial indexes). Prove with `EXPLAIN QUERY PLAN` in `apps/web/test/store/migration.test.ts` that Hot feed and Latest use the indexes, and that the pipeline's `loadConfig` still accepts the settings
- [x] T005 [P] [tests] Test-first: `apps/web/src/domain/feedPath.ts` (`feedPath`, `parsePage`, `parseTopic`, `parseDay`) per `contracts/modules.md` and `contracts/routes.md`, including `/page/1`, leading zeros, unknown Topics and impossible dates
- [x] T006 [tests] Write `apps/web/scripts/seed.ts` and `seed:local`: apply migrations to the local database, then insert deterministic sample Stories relative to a given time: 70+ Published across all Topics and several days, two Pinned, Hot and not Hot, closed, hidden, Merged twice in a chain, Published without Headline, not Published, with a previous Story, links-only, Items from every Source kind, a removed Item, an Item with a `javascript:` link, text containing HTML. It must refuse to run against a remote database. Depends on T004
- [x] T007 [risky] Write `apps/web/src/middleware.ts` for security and cache headers on every response, errors included, per `contracts/routes.md` (Headers). Reader errors answer 503 with a short page, `no-store`, and no details. The Astro adapter adds its own default Cloudflare cache headers: prove on the built Worker that ours win. Tests in `apps/web/test/admin/headers.test.ts`
- [x] T008 [P] [ui] Create `apps/web/src/layouts/Page.astro`, `src/styles/site.css` and header, footer and not-found components: compact list look, light and dark from the reader's system, usable from 320 px, skip link, visible focus, canonical address, link previews, feed discovery links, Cloudflare Web Analytics only when `WEB_ANALYTICS_TOKEN` is set, `src/pages/404.astro` and `src/pages/500.astro`
- [x] T009 [feature] Add `apps/web/playwright.config.ts` (builds, seeds a fresh local database, starts `astro preview`; phone and desktop sizes), a first smoke test in `apps/web/e2e/smoke.spec.ts`, and a parallel `web` job in `.github/workflows/ci.yml` that runs `astro check` and Playwright and uploads the report on failure. Depends on T006

**Checkpoint**: the empty site builds, is tested in CI and sends the right headers.

---

## Phase 3: User Story 1 - See what is hot (P1) 🎯 MVP

**Goal**: Hot feed, Latest, Topic chips, Load more. **Independent test**: seeded Stories appear in the right order on every tab, Topic and page.

- [x] T010 [US1] [feature] Test-first: `listFeed` in `apps/web/src/store/readerStories.ts` with the one shared visibility condition, order and distinct-Source count from `data-model.md`, and the Hot level from settings. Tests in `apps/web/test/store/readerStories.test.ts` cover every kind of Story that must not appear
- [x] T011 [US1] [ui] Create `apps/web/src/components/StoryRow.astro`, `TopicChips.astro`, `StoryTime.astro` and `FeedList.astro` (the header links are the tabs) (FR-007, FR-009 to FR-011), with the empty message. Times are UTC and labelled
- [x] T012 [US1] [feature] Create the feed routes under `apps/web/src/pages/` from `contracts/routes.md` (Hot, Latest, Topics, pages), sharing one loader, with the `/page/1` redirect and 404 rules. Depends on T010, T011
- [x] T013 [P] [US1] [tests] Test-first: `apps/web/src/scripts/loadMore.ts` (research R7): adds the next page's Stories without duplicates, updates or removes the link, falls back to normal navigation on failure, announces the result to screen readers. Tests in `apps/web/test/scripts/loadMore.test.ts`
- [x] T014 [US1] [tests] Playwright: `apps/web/e2e/feed.spec.ts` for order, badge, Topic chips, tabs, Load more with and without scripts, `/page/2`, 404s, and no hidden, Merged or unpublished Story on any page

**Checkpoint**: the MVP works on its own.

---

## Phase 4: User Story 2 - Read one Story (P1)

**Goal**: permanent Story page. **Independent test**: open each seeded Story's address and compare with the spec.

- [x] T015 [US2] [feature] Test-first: `apps/web/src/domain/itemLabel.ts` and `bumpTimeline.ts` per `contracts/modules.md`: X Items never show their text and link to the post, only `http` and `https` links are used, Bumps are grouped by UTC day
- [x] T016 [US2] [feature] Test-first: `findStoryPage` in `apps/web/src/store/readerStories.ts`: Items, Bumps, "Previously" (follows Merges, only when visible), Merged chains, missing. It must not read `items.excerpt`. Depends on T010
- [x] T017 [US2] [ui] Create `apps/web/src/pages/stories/[id].astro` and its components: every part in FR-013 to FR-017, long Bump timelines folded, 301 to the survivor, 404 otherwise. Depends on T015, T016
- [x] T018 [US2] [tests] Playwright: `apps/web/e2e/story.spec.ts` for all six acceptance scenarios, the unsafe link, HTML shown as text, and link previews

---

## Phase 5: User Story 3 - Correct the feed (P2)

**Goal**: `/admin` with Pin, Hide and Merge. **Independent test**: strangers are refused; each action changes the reader pages as specified, and the pipeline's own code accepts the result.

- [x] T019 [US3] [risky] Test-first: `verifyAdmin` in `apps/web/src/admin/access.ts` (research R4) and its use in `src/middleware.ts` for everything under `/admin`, plus the `Origin` check for posts. Tests in `apps/web/test/admin/access.test.ts`: missing or wrong signature, algorithm, issuer, audience (a tester's token), email, expiry, missing settings, unreachable keys, address tricks such as `//admin`, `/Admin` and encoded letters
- [x] T020 [US3] [risky] Test-first: `checkMerge` in `apps/web/src/domain/mergeRules.ts` with every refusal reason in `contracts/modules.md`
- [x] T021 [US3] [risky] Test-first: `applyAction` in `apps/web/src/store/adminActions.ts` for Pin, unpin, Hide, unhide and Merge as single transactions with their log entry, per `data-model.md` and research R5. Tests in `apps/web/test/store/adminActions.test.ts`: each rule, each effect, the same form sent twice, a chain of Merges, a run in progress, and Bumps from the same run. After a Merge, load the database with the pipeline's `loadEngineInput` and `advance` and prove the run succeeds, now and 31 days later, and that a matching Item joins the survivor. Depends on T004, T020
- [x] T022 [US3] [feature] Test-first: `apps/web/src/store/adminStories.ts`: the admin list with state filter, words in Headline or Item titles, paging, and the two sides of a Merge
- [x] T023 [US3] [ui] Create `apps/web/src/pages/admin/index.astro` and `admin/merge.astro` as plain forms per `contracts/routes.md`, with messages for every result and refusal. Depends on T022
- [x] T024 [US3] [risky] Create `apps/web/src/pages/admin/actions.ts`: validate the form, call `applyAction`, answer 303 with a message code, accept only `POST`. Depends on T019, T021
- [x] T025 [US3] [tests] Playwright: `apps/web/e2e/admin.spec.ts` with a local key server that signs test tokens: a stranger, a tester and a forged token are refused on every admin address; Pin, Hide, unhide and Merge change the reader pages; a Merge is refused during a run; a post from another origin is refused. Depends on T023, T024

---

## Phase 6: User Story 4 - Browse the Archive (P2)

**Goal**: every Story by day and Topic. **Independent test**: seeded days and Topics list exactly their Stories.

- [x] T026 [US4] [feature] Test-first: `listArchiveDays` and `listArchiveDay` in `apps/web/src/store/readerStories.ts`, with UTC day limits, and the routes `apps/web/src/pages/archive/index.astro`, `[day]/index.astro` and `[day]/[topic].astro`, reusing T011's components. Depends on T011
- [x] T027 [US4] [tests] Playwright: `apps/web/e2e/archive.spec.ts` for all four acceptance scenarios

---

## Phase 7: User Story 5 - Follow Lexer from a feed reader (P3)

**Goal**: RSS, JSON feed, sitemap, robots.txt. **Independent test**: outputs parse and follow their formats.

- [x] T028 [P] [US5] [tests] Test-first: `apps/web/src/feeds/rss.ts`, `jsonFeed.ts` and `sitemap.ts` per `contracts/routes.md`: escaping, permanent identity, missing summary, illegal XML characters, valid dates
- [x] T029 [US5] [feature] Add `listRecent` and sitemap queries to `apps/web/src/store/readerStories.ts`, and the routes `feed.xml`, `feed.json`, `sitemap.xml`, `sitemaps/pages.xml`, `sitemaps/stories-[n].xml` and `robots.txt` in `apps/web/src/pages/`. Depends on T010, T028
- [x] T030 [US5] [tests] Playwright: `apps/web/e2e/feeds.spec.ts`: each address answers with the right type, feeds are discoverable, and no Story that readers can't see is in any of them

---

## Phase 8: User Story 6 - Know who runs this (P3)

**Goal**: about and privacy pages. **Independent test**: both open from every footer and their claims are true.

- [x] T031 [US6] [ui] Create `apps/web/src/pages/about.astro` and `privacy.astro` (FR-022, FR-023). The contact address is `hello@lexer.news`; the Admin creates that mailbox before launch
- [x] T032 [US6] [tests] Playwright: `apps/web/e2e/pages.spec.ts`: footer links, no cookies set, no third-party requests, and axe checks (WCAG 2.2 AA, light and dark) on every page type

---

## Phase 9: Polish and launch

- [x] T033 [claude] Look at every page in a browser on phone and desktop sizes, light and dark, and send fixes to the lanes; measure the home page on a throttled phone profile against SC-001 (2.5 s). `npx e2e explore` runs before the public launch (`launch.md`)
- [x] T034 [P] [claude] Write `apps/web/README.md` and `specs/002-web-feed/launch.md` (Access applications first, with a 24-hour session for `/admin`, then migration, deploy, custom domain, checks, private test, W3C feed check, public launch, removing testers' emails, outside check for the home page), and update `docs/PLAYBOOK.md`, its delegation table included
- [x] T035 [claude] Run `test-guard`, `clean-code-guard`, `docs-guard` and `code-review` on the whole diff against `main`, and fix what they find
- [x] T036 [claude] Open the PR and stop for the Admin's approval to merge
- [ ] T037 [claude] With the Admin's approval for each step: follow `specs/002-web-feed/launch.md` up to the private site
- [ ] T038 [claude] After step A10: prove the feature on real Stories (`quickstart.md`), then retro

---

## Dependencies

- Phase 1, then Phase 2, then the user stories.
- US1 comes first: US2, US4 and US5 reuse its store file and components. US3 needs only Phase 2, except for its Playwright test, which looks at US1's pages. US6 needs only T008.
- T010, T016, T026 and T029 change the same file, so they run one after another.

## Running in parallel

- Phase 2: T003, T004, T005 and T008 together. Then T006 and T007, then T009.
- US1 and US3: T010 and T013 beside T019 and T020.
- Later: T015 beside T021; T028 beside T026; T031 at any time after T008.
- At most three delegates at once, each in its own worktree when their files could overlap.

## Order of delivery

1. **MVP**: Phases 1 to 4: readers can browse and share Stories.
2. **Needed before the private test**: Phase 5, so mistakes can be corrected.
3. **Needed before launch**: Phases 6 to 9.
