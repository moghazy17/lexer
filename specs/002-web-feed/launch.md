# Launch checklist: Web feed

Do these in order. Each production step needs the Admin's yes. Work between pipeline runs, which start every 3 hours on the hour (UTC).

## 1. Private site

The sign-in must exist before the domain is connected. Otherwise the site is public for a moment.

- [x] **Zero Trust** is turned on for the Cloudflare account (free plan). Note the team domain.
- [x] **Access application "Lexer admin"** for `lexer.news/admin`: allow only the Admin's email, session 24 hours. Note its audience tag.
- [x] **Access application "Lexer before launch"** for `lexer.news`: allow the Admin and the invited testers by email.
- [x] Put `ACCESS_TEAM_DOMAIN` and `ACCESS_ADMIN_AUD` in `apps/web/wrangler.jsonc`.
- [x] **The pipeline with the Haiku Relevance check is deployed** (`npm run deploy` in `apps/pipeline`). It adds the setting `relevance.pass_mark`, and `/admin` answers 503 without it.
- [x] **Migration** `0010_web_feed.sql`, from `apps/web`: list first, then apply.

      npx wrangler d1 migrations list lexer --remote
      npx wrangler d1 migrations apply lexer --remote

- [x] **Check the next pipeline run** completes with the new migration.
- [x] **Deploy without a domain**, from `apps/web`: `npm run deploy`. Nobody can reach the Worker yet. (Done before `routes` was added to `wrangler.jsonc`; the same command now deploys with the domain.)
- [x] **Secret**: `npx wrangler secret put ADMIN_EMAIL` (the Admin types it).
- [x] **DNS**: write down the old Vercel records for `lexer.news`, then delete only those. Leave the mail records (MX, SPF, DKIM, `_dmarc`) alone.
- [x] **Connect the domain**: add `lexer.news` as a custom domain in `apps/web/wrangler.jsonc` and deploy.

Check, in this order:

- [x] A private browser window gets the sign-in page for `/`, `/stories/x`, `/feed.xml` and `/admin`.
- [x] After the Admin has opened `/`, a stranger still gets the sign-in page (a cached page must not leak).
- [ ] A tester can open `/` and is refused at `/admin`.
- [x] The Admin can open `/admin`, and Pin and unpin a Story.
- [x] The signed-in Admin's responses for `/`, `/feed.xml`, `/archive`, a missing Story and `/admin` show the headers from `contracts/routes.md`. (A plain `curl -I` only gets the sign-in redirect before launch.)
- [ ] Mail to and from `lexer.news` still works.
- [ ] The next pipeline run completes.

To go back: remove the custom domain. The migration only adds things and can stay.

## 2. Before Publishing (playbook step A10)

- [ ] The pipeline never uses an X post's text as a Headline (spec, Assumptions).
- [ ] `hot.badge` is chosen together with `publish.bar`.
- [ ] After the first Published Stories: they appear within 5 minutes; Hide removes one within 1 minute; a Merge of two real duplicates is followed by a completed run.

## 3. Private test

- [ ] About 10 tech readers use the site for a week. Ask what was useful, what was missing, and whether they came back (SC-010).
- [ ] `npx e2e explore` has been run, and each real bug has a Playwright test.

## 4. Public launch

- [ ] The mailbox `hello@lexer.news` receives mail.
- [ ] **Web Analytics**: create the site in Cloudflare, put its token in `WEB_ANALYTICS_TOKEN`, deploy.
- [ ] **Remove "Lexer before launch"**, which also removes the testers' addresses. Keep "Lexer admin".
- [ ] `/admin` still asks for the sign-in, and `/` opens for everyone and sets no cookie.
- [ ] Update the pre-launch section of `/privacy`.
- [ ] An outside monitor checks the home page every few minutes and alerts the Admin (FR-036).
- [ ] Both feeds pass the W3C Feed Validator, and Google Search Console accepts the sitemap.
