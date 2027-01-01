# Research: Web feed

Platform facts were read on 2026-12-27 from developers.cloudflare.com and the Astro docs source on GitHub.

## R1. Astro adapter version

- **Decision**: Astro 7 with `@astrojs/cloudflare` 14.4.x, pinned below 15.
- **Rationale**: 15.0.0 drops Wrangler and its configuration file for Cloudflare's new `cf` tool. The pipeline deploys with Wrangler, and one toolchain is simpler. 14.4 supports Wrangler 4.125 and later; the repo has 4.152.
- **Alternatives**: version 15 now (two deploy tools, first major release); no framework (the constitution names Astro).
- Sessions are turned off, so no KV store is created. Images aren't used.

## R2. Addresses

- **Decision**: ADR-0012 for Story pages. Tabs, Topics and pages use paths, never query strings. Full list in [contracts/routes.md](contracts/routes.md).
- **Rationale**: every view is crawlable and has its own cache entry.

## R3. Caching

- **Decision**: turn on Workers Cache. Reader responses send `Cloudflare-CDN-Cache-Control: max-age=30, stale-if-error=30` and `Cache-Control: no-cache` for browsers. `/admin` sends `no-store`.
- **Rationale**: D1 can refuse every query for about 10 seconds when overloaded (AGENTS.md). Serving the last copy covers that. 30 + 30 seconds stays within the 1-minute Hide limit without any purge code.
- **Facts**: responses without a cache header are cached for 2 hours, so every response must set one. `s-maxage` turns off serving stale copies, so it isn't used. Without an explicit `stale-if-error`, old copies are served indefinitely on errors. Each deploy starts with an empty cache.
- **Alternatives**: purge on every admin action (more code, and still needs a short limit if a purge fails); no cache (no protection when D1 is overloaded).
- **To check at the first deploy**: Access must refuse a stranger even for a page that is already cached.

## R4. Admin identity

- **Decision**: verify the `Cf-Access-Jwt-Assertion` header with `jose`: RS256 signature against the team's published keys, issuer, the admin application's audience, expiry, and the Admin's email.
- **Rationale**: Cloudflare's simpler `ctx.access` isn't passed to Workers that have static assets, and Astro sites do. When two Access applications overlap, the more specific path wins, so `/admin` gets its own rule and its own audience.
- **Testing**: Playwright signs tokens with a throwaway key served by a small local key server. The Worker's code has no test bypass.
- The token may list other audiences too. In production, the Admin's token named both Lexer applications after a sign-in to the site and to `/admin` (2027-01-01), so the admin audience must be among them, not the only one.
- Settings: `ACCESS_TEAM_DOMAIN` and `ACCESS_ADMIN_AUD` as variables, `ADMIN_EMAIL` as a secret.

## R5. Merge

Read from the pipeline's code (`store/stories.ts`, `domain/matching.ts`, `domain/storyEngine.ts`):

- The match stage reads Stories, computes, then writes everything in one transaction. A Merge between the read and the write could be partly undone, so Merge is refused while a run holds its lease.
- The run fails with "Missing merged Story survivor" if it loads a Merged Story without its survivor. It loads closed Stories for 30 days, or longer when a new Item matches one of their keys. Moving the keys to the survivor and requiring an active survivor rule this out: the survivor always closes later than the Story Merged into it.
- A run whose lease expired could still write old decisions after a Merge, because the grouping writes don't check the lease. It can't happen in production: Cloudflare stops a scheduled run after 15 minutes and the lease lasts 20 (`RUN_LEASE_MS`). Keep the lease longer than that limit.
- The engine skips Merged Stories when scoring, and scores the survivor from its Items. So moving the Items is enough; no pipeline change is needed.
- Since ADR-0011 the pipeline judges Stories after matching. It skips hidden and Merged Stories when it loads them and again before Publishing. A Merge marks an unpublished survivor's verdict as stale, so it is judged again with its new Items.
- Known and accepted: when a failed run resumes after a Merge, it may still write a summary for the closed Story. Nobody sees it, and it costs a fraction of a cent.
- **Decision**: one D1 batch, which is a transaction. Its first statement writes the log entry only if every rule holds. The other statements act only if that entry exists.

## R6. Hot level

- **Decision**: a new setting `hot.badge`, added by the migration, provisional value 2.
- **Rationale**: the pipeline ignores settings it doesn't know, except that they change the recorded configuration version, which is harmless. The production bar is chosen in step A10, and this value with it.

## R7. Load more

- **Decision**: a normal link to the next page. A small script fetches that page, adds the Stories that aren't shown yet, and updates the link.
- **Rationale**: the same HTML serves readers, crawlers and the script, so no extra endpoint is needed.

## R8. Reader-flow tests

- **Decision**: Playwright starts the built site with `astro preview`, which uses the real Workers runtime, on a freshly seeded local database. CI runs it as a separate job in parallel with the current one.
- Accessibility is checked with `@axe-core/playwright` on each page type, in light and dark.

## R9. Visit counts

- **Decision**: Cloudflare Web Analytics by its script tag, present only when a token is configured. The token isn't secret.
- **Rationale**: an explicit tag works with a strict Content Security Policy and is visible in the code.
