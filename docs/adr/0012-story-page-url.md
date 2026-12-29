# Story pages live at /stories/<Story id>, forever

Status: accepted, 2026-12-27.

Every Story page has one address:

```
https://lexer.news/stories/<Story id>
https://lexer.news/stories/s_01JG3Q6V8ZK4T0M2R9XW5BHDNE
```

- The id is `stories.id`, exactly as stored: `s_` plus 26 capital letters and digits. The pipeline creates it with the Story and never changes it.
- No Headline text in the address, no trailing slash, no query string.
- A Merged Story's address redirects permanently (301) to its final survivor. A hidden or unpublished Story answers 404.
- `storyUrl(id)` in `packages/shared` is the only place that builds the address. The web feed, both feeds, the sitemap, Discord, Telegram and email all use it.

Digests and Channels send these links to places Lexer can't edit later, so the format can't change after the first one is sent.

## Considered Options

- **`/stories/<id>/<headline-words>`**: easier to read in a chat, but Headlines get rewritten, so each link would need a redirect. It can be added later without breaking the short form.
- **`/stories/<headline-words>`**: breaks on every rewrite and needs a table of old names.
- **Short number**: tidier, but needs a new column written by the pipeline and shows how many Stories exist.
