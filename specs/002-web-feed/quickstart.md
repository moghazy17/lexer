# Quickstart: Web feed

These commands exist once the setup tasks are done. Run them from `apps/web`.

```
npm run seed:local     # local database with sample Stories; never touches production
npm run dev            # http://localhost:4321
npm test               # Vitest
npm run test:e2e       # Playwright: builds, seeds and starts the site itself
```

## Try it

1. `/`: a Pinned Story leads, the rest follow by Hot score, some have the Hot badge.
2. Pick Security, then Latest: the Topic stays.
3. Press "Load more": Stories are added below. With scripts off, page 2 opens.
4. Open a Story: Items, Bump timeline and "Previously" are there. An X Item reads "Post by @handle on X".
5. `/admin`: refused, because there is no sign-in locally. The Playwright tests cover the signed-in flows.

## Prove it in production (playbook step 11, after step A10)

- A stranger is refused before launch, also on a page that is already cached.
- A tester can open `/` but not `/admin`.
- After a real run, new Stories appear within 5 minutes.
- Hide a Story and check that it's gone within 1 minute; unhide it.
- Merge two real duplicates between runs, then check that the next run completes.
- Both feeds pass the W3C Feed Validator once the site is public.
