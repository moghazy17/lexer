# Calibration

`tools/calibrate` replays recorded pipeline runs through the pure `storyEngine` and scores candidate
settings against a hand-labelled set. Use it before launch, and again whenever matching, the Relevance
check or Publishing looks off. The calibration commands leave D1 untouched. The `judge` command
(section 5) and `summary-trial` command (section 6) call the network.

## 1. Export the recorded data

With at least 9 days of completed runs and `publish.bar = 99`, from the repo root:

```sh
npx wrangler d1 export lexer --remote --output=tools/calibrate/data/dump.sql
```

`tools/calibrate/data/` is gitignored. The dump holds real Source content, so keep it local. D1 can't
answer queries during an export, which takes about 2 minutes, so don't start one near a run (every 3
hours, on the hour, UTC).

Then prove that the replay still matches production:

```sh
npm run calibrate -- --check
```

It replays the recorded runs with the settings in the dump and compares grouping, closed Stories, the
free check and Hot scores with what production stored. Expect about 100% on all four. Lower
numbers mean the pipeline changed during the replayed runs, or the replay has a bug: use a later
`--since`, or fix the tool before trusting it.

## 2. Label at least 100 real Items

`labels.jsonl` holds one JSON object per line. It has 316 real Items, first seen 2026-12-13 to 2026-12-25,
labelled on 2026-12-25. Add newer Items when the scope or the Sources change.

| Field | Type | Meaning |
|---|---|---|
| `item_id` | string | `items.id` from the dump |
| `story_label` | string | Any name you choose for the real-world event. Items about the same event share a label; everything else gets a different one. |
| `on_topic` | boolean | `true` if the event is about AI, dev tools, open source or security |
| `boundary_pair` | string, optional | A name shared by two Items that sit on either side of the topic line, such as AI regulation versus unrelated politics that mentions an AI company |

How to label:

- Pick Items first seen inside the replayed period (see `--since`). Items grouped earlier can't show
  what new settings would do, so they aren't measured.
- Pick Items from several days and from every Source, not only the top of one feed.
- Label by event, not by link: an HN post, a lab blog post and an X post about the same release share
  one `story_label`.
- Include at least 10 boundary pairs. Each pair has one on-topic and one off-topic Item.
- When you are unsure whether an Item is on topic, leave it out instead of guessing.

## 3. Run

From the repo root:

```sh
npm run calibrate -- --labels tools/calibrate/labels.jsonl
```

| Flag | Default | Meaning |
|---|---|---|
| `--dump` | `tools/calibrate/data/dump.sql` | Path to the D1 export |
| `--labels` | required, except with `--check` | Path to the labelled set |
| `--check` | off | Compare the replay with production instead of trying settings |
| `--since` | 14 days before the last run | Replay start, such as `2026-12-13`. The replay begins with the Stories production had then. |
| `--t-match` | `0.75,0.8,0.85` | Grid for `match.t_match` |
| `--t-anchor` | `0.65,0.7,0.75` | Grid for `match.t_anchor` |
| `--relevance` | `0,0.05,0.1,0.15` | Grid for `relevance.threshold`, the free check's pass mark. For the Haiku Relevance check, see section 5 |
| `--publish-bar` | `0.8,1,1.2` | Grid for `publish.bar` |
| `--rss` | `0.7,0.9` | Grid for `hot.rss_contribution` |
| `--hot-presets` | `baseline,gentle,strict` | Named `hot.map_knots` presets |
| `--json` | off | Print JSON instead of a table |

The report lists, for each grid point:

- matching F1 (B-cubed over `story_label`), against SC-003 (at least 90%);
- duplicates: the share of labelled Published Stories whose event also has another Published Story,
  against SC-003 (under 5%);
- off-topic Items rejected and on-topic Items lost, against SC-007a (at least 90% and at most 5%), and
  boundary-pair accuracy;
- the lowest and highest daily average of Published Stories over any 7 days, against SC-009 (10–25).
  The first replayed day is left out, because it Publishes the backlog;
- the targets it misses. Fewer than 100 measured labels also counts as a miss.

Points that miss the fewest targets come first. If every point misses one, the tool says so: don't
apply any of them.

Each pair of match settings takes about 30 seconds, so the default grid takes about 5 minutes. The
other flags add little time.

## 4. Apply

Write the chosen values to `settings`, one key at a time:

```sh
npx wrangler d1 execute lexer --remote --command "update settings set value='0.82' where key='match.t_match'"
```

Values are JSON, so `hot.map_knots` takes an array such as `'[[0,0],[2,0.35],[5,1.4],[6,1.5]]'`.

## 5. Judge the Relevance check

`judge` measures the Haiku Relevance check itself. It sends each labelled Item to Haiku alone, with the
production prompt and options, and scores the answers against the labels. It spends money: the keys
come from `ANTHROPIC_API_KEY` and `AI_GATEWAY_TOKEN` in the environment, and the gateway route is read
from `apps/pipeline/wrangler.jsonc`.

From the repo root:

```sh
npm run judge -- --labels tools/calibrate/labels.jsonl --max-usd 0.05
```

| Flag | Default | Meaning |
|---|---|---|
| `--dump` | `tools/calibrate/data/dump.sql` | Path to the D1 export |
| `--db` | | Instead of `--dump`: a SQLite file already loaded from the export, opened read-only. Much faster for repeated rounds |
| `--labels` | required | Path to the labelled set |
| `--max-usd` | required | Spend stop. Before every call, none starts once confirmed spend plus a pessimistic estimate, retries included, for every call in flight would pass it. A call whose billing is unknown counts at its estimate |
| `--thinking` | production (`disabled`) | Experiment only: `disabled` or `adaptive` |
| `--max-tokens` | production (`80`) | Experiment only |
| `--out` | `tools/calibrate/data/judge-<date-time>.json` | Where the full result goes |

The labelled set is split into two fixed halves, **tune** and **check**, by a hash of `story_label`, so
Items of one Story always share a half and adding labels moves none. For each half and in total, the
report prints the share of off-topic Items rejected and of on-topic Items lost at every pass mark from
10 to 90, then the counts of refusals, other unusable answers, failed calls, skipped Items (no prompt),
tokens and dollars. Unusable answers stay out of the shares.

The wrong-answer report treats Find and Big news as on-topic and neither as off-topic. It lists
Items from the tune half and prints counts for the check half.

## 6. Compare Story summaries

The trial puts each stored Haiku summary beside the fallback answer and the links-only Headline.
It reads the Items from a local export, uses the pipeline's summary input builder and validates the
fallback answer with the same rules as the pipeline. The input builder can fetch README heads,
model-card heads and top Hacker News comments. Workers AI requests run one at a time with a
75-second timeout and no retry. Set `CLOUDFLARE_API_TOKEN` in the environment. The Workers AI
account comes from `account_id` in `apps/pipeline/wrangler.jsonc`.

From the repo root, with the Admin's approval for the calls:

```sh
npm run summary-trial -- --latest 10 --max-neurons 1500
```

| Flag | Default | Meaning |
|---|---|---|
| `--stories` | | Comma-separated Story ids, in comparison order. Unknown ids and Stories without Haiku summaries are skipped and reported |
| `--latest` | | Number of newest Stories with Haiku summaries, ordered by Story creation time. Private summaries are included. Give exactly one of `--stories` and `--latest` |
| `--max-neurons` | required | Positive integer. A call starts only if the Neurons used plus its estimate fit within this limit. Unknown usage counts at the pre-call estimate |
| `--dump` | `tools/calibrate/data/dump.sql` | Path to the D1 export |
| `--db` | | SQLite file already loaded from the export, opened read-only. Use this in place of `--dump` |
| `--out` | `tools/calibrate/data/summary-trial-<date-time>.json` | New local JSON file for the full comparison. Keep it on the Admin's machine |

Set the trial limit within the Neurons still available for fallback summaries that UTC day.
The terminal shows the Headlines, fallback status, counts and Neurons used. Review the JSON for the
full text. When the trial uses Neurons, it prints the SQL for the Admin to add that usage to
`spend` for each UTC day. The trial leaves the production ledger and Stories untouched.
