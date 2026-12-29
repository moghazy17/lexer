# web

The `lexer-web` Worker: the public site, its feeds and the private admin page. It reads the database that
[`apps/pipeline`](../pipeline/README.md) writes, and changes only what the Admin changes. Terms are defined
in [`GLOSSARY.md`](../../GLOSSARY.md); the design is in
[`specs/002-web-feed/`](../../specs/002-web-feed/).

## Run it locally

From `apps/web`:

```sh
npm run seed:local     # migrations and sample Stories in the local database
npm run dev            # http://localhost:4321
```

`seed:local` replaces the Stories, Items, Sources, runs and Bumps in your local database. It can't reach
production.

`/admin` answers 403 locally, because there is no sign-in. The Playwright tests cover the signed-in pages.

## Test

```sh
npm test                               # Vitest: pure modules in Node, queries and admin code in workerd
npx vitest run --project domain        # only the pure modules
npx playwright install chromium        # once
npm run test:e2e                       # builds the site, seeds its own database, runs the browser tests
npm run typecheck
```

The browser tests use their own ports and their own database under `.wrangler/`, so a running dev server and
your local data stay as they are.

## Layout

| Folder | Holds |
|---|---|
| `src/domain`, `src/feeds` | Pure code: addresses, Item labels, Merge rules, feed output. A lint rule keeps D1 and Workers modules out |
| `src/store` | Every D1 query. `readerStories.ts` holds the one rule for which Stories readers may see |
| `src/admin` | The sign-in check, form parsing and messages |
| `src/fetch.ts` | Entry of every request: refuses, renders, adds headers |
| `src/pages`, `src/pages-data` | Addresses, listed in [`contracts/routes.md`](../../specs/002-web-feed/contracts/routes.md) |

Things that are easy to break:

- Build a Story page address only with `storyUrl()` or `storyPath()` from `@lexer/shared` (ADR-0012).
- Every response needs a cache header. Without one, Workers Cache keeps it for 2 hours. `src/responseHeaders.ts`
  sets them all, and nothing may be cached for more than 60 seconds, or a hidden Story stays visible.
- The Content Security Policy blocks inline scripts and styles.
- The match stage of the pipeline reads what a Merge writes. `test/store/adminActions.test.ts` runs the
  pipeline's own code after a Merge; keep those tests when either side changes.

## Settings

| Name | Where | Meaning |
|---|---|---|
| `ACCESS_TEAM_DOMAIN` | `wrangler.jsonc` | `https://<team>.cloudflareaccess.com` |
| `ACCESS_ADMIN_AUD` | `wrangler.jsonc` | Audience tag of the Access application for `/admin` |
| `ADMIN_EMAIL` | secret | The Admin's sign-in address |
| `WEB_ANALYTICS_TOKEN` | `wrangler.jsonc`, optional | Cloudflare Web Analytics; no script without it |
| `hot.badge` | `settings` table | Hot level: the Hot score that earns the Hot badge |

If any of the first three is missing, `/admin` refuses everyone.

## Deploy

The first deploy has its own order: [`launch.md`](../../specs/002-web-feed/launch.md). After that, from
`apps/web`, apply new migrations before deploying:

```sh
npx wrangler d1 migrations apply lexer --remote   # with CLOUDFLARE_ACCOUNT_ID set, as for the pipeline
npm run deploy                                    # builds, then deploys
```

Always deploy with `npm run deploy`. The browser tests leave a build with test sign-in settings in `dist/`.
