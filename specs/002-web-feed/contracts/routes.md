# Contract: addresses

Base: `https://lexer.news`. Topics in addresses are lower case: `models`, `tools`, `repos`, `security`, `industry`. No trailing slashes.

## Reader pages

| Address | Shows |
|---|---|
| `/` | Hot feed, page 1 |
| `/page/N` | Hot feed, page N |
| `/topics/<topic>` and `/topics/<topic>/page/N` | Hot feed for one Topic |
| `/latest` and `/latest/page/N` | Latest |
| `/latest/topics/<topic>` and `/latest/topics/<topic>/page/N` | Latest for one Topic |
| `/stories/<Story id>` | Story page ([ADR-0012](../../../docs/adr/0012-story-page-url.md)) |
| `/archive` | every day with Stories, by month |
| `/archive/YYYY-MM-DD` and `/archive/YYYY-MM-DD/<topic>` | one day |
| `/about`, `/privacy` | fixed pages |

- `.../page/1` redirects (301) to the address without a page. A page past the end, a malformed number, an unknown Topic, and an impossible or empty day answer 404. An empty Hot feed, Latest or Topic answers 200 on its first page, with a message.
- Every page names its canonical address.
- A Merged Story answers 301 to its final survivor, or 404 if the survivor isn't visible.

## Feeds and crawlers

| Address | Format |
|---|---|
| `/feed.xml` | RSS 2.0, 50 newest |
| `/feed.json` | JSON Feed 1.1, 50 newest |
| `/sitemap.xml` | index of the files below |
| `/sitemaps/pages.xml` | fixed pages, Topics, Archive days |
| `/sitemaps/stories-N.xml` | 10,000 Stories each |
| `/robots.txt` | allows all, disallows `/admin`, names the sitemap |

In both feeds an entry's permanent identity and link are the Story page address. Topic is the category or tag. Without a summary, the entry has only its Headline and link.

## Admin

| Request | Does |
|---|---|
| `GET /admin` | list; `?state=published\|unpublished\|hidden\|pinned`, `?q=words`, `?page=N` |
| `GET /admin/merge?story=<id>&with=<id>` | both Stories side by side; the Admin picks the survivor and confirms |
| `POST /admin/actions` | form fields `id`, `action`, `story`, and `survivor` for a Merge |

- Without the Admin's verified identity: 403 for every address under `/admin`, with the same answer whatever the reason.
- A POST whose `Origin` isn't the site itself: 403.
- After an action: 303 back to the list with a message. A refused action changes nothing and says why.
- `POST` is the only method that changes data.

## Headers

| Response | Browser | Cloudflare |
|---|---|---|
| Reader pages, feeds, 404 | `no-cache` | `max-age=30, stale-if-error=30` |
| `/admin` and errors | `no-store` | not cached |
| Hashed styles and scripts | 1 year | 1 year |

All pages send a Content Security Policy without inline scripts, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and forbid framing.
