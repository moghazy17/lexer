# Lexer

A news feed for tech readers: AI, dev tools, open source and security. `apps/pipeline` collects and scores
Stories; `apps/web` shows them and holds the admin page. Nothing is Published yet: `publish.bar` is 99 on
purpose.

## Where to look

- `docs/PLAYBOOK.md`: read it first for what is done, what is next and in which order. After editing it,
  run `npm run playbook`; CI fails on a stale `docs/playbook.html`.
- `.specify/memory/constitution.md`: the binding rules (test-first domain logic, budget caps, guards).
- `GLOSSARY.md`: the only allowed domain terms, in code and prose.
- `docs/adr/`: binding decisions. Contradicting one takes a new ADR.
- `specs/001-pipeline-core/`: change the spec in the same PR as the behaviour it describes.
- `tools/calibrate/README.md`: when changing matching, the Relevance check, Hot scores or Publishing.

## Ask first

Get the Admin's yes for each merge, deploy, production write and new paid call. The Admin enters secret
values; you may list secret names.

## Tests

- One test in `apps/pipeline/test/run/budget.test.ts` simulates 240 runs and takes over 2 minutes. Run it
  beside the other shards, and the affected files only while iterating.
- Several suites at once overload the machine and tests hit their 5-second timeout. Rerun a timed-out file
  alone before calling it a failure; `--maxWorkers=2` helps.
- Fakes hide Workers limits. `fetch` there has no `redirect: 'error'`, which once would have broken every
  paid call with all tests green. Pass new request options through a real `Request` in a `test/run` test.

## D1

- D1 refuses every query for about 10 seconds when it is overloaded, and that has killed production runs.
  Before changing a query in the match stage, compare its total SQLite time on the production export with
  the old one: paging that repeats a subquery made it 2.3 times slower.
- BLOBs arrive as number arrays, many times larger than the vector. Decode each page as it arrives.
- To change a CHECK on `stories`, add a column, copy, drop and rename. Other tables reference `stories`, so
  a rebuild can break them. `migrations/0006_security_topic.sql` (PR #9) shows how.
- Parallel branches each take their own migration number. A gap is fine.

## Production

- Runs start every 3 hours on the hour (UTC) and take about 3 minutes; the watchdog runs at minute 17. Work
  between them, apply migrations before the deploy, and check the next run afterwards.
- From `apps/pipeline`, use `npm run run-now` to request a run at least 30 minutes from the last start and the next slot, or let the next scheduled run serve it.
- From `apps/pipeline`, set `CLOUDFLARE_ACCOUNT_ID` to the `account_id` in `wrangler.jsonc`: some
  `wrangler d1` commands ignore the config and fail.
- Load changed settings or examples with targeted SQL. `scripts/seed.ts` without flags overwrites Source
  settings.
- For a run that died, read `runs.stats` (`error`, `stageMs`) and then the Worker's logs, kept 7 days.
- `tools/calibrate/data/` holds real content from production. It stays on this machine.
