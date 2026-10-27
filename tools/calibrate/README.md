# Calibration

`tools/calibrate` replays recorded pipeline runs through the pure `storyEngine` and scores candidate
settings against a hand-labelled set. Use it before launch, and again whenever matching, the Relevance
check or Publishing looks off. It never touches D1 or the network.

## 1. Export the recorded data

After 3–5 days of deployed runs with `publish.bar = 99`, from the repo root:

```sh
npx wrangler d1 export lexer --remote --output=tools/calibrate/data/dump.sql
```

`tools/calibrate/data/` is gitignored. The dump holds real Source content, so keep it local.

## 2. Label at least 100 real Items

`labels.jsonl` holds one JSON object per line. The 20 rows committed here are examples with made-up
ids; replace them with real Items from the dump.

| Field | Type | Meaning |
|---|---|---|
| `item_id` | string | `items.id` from the dump |
| `story_label` | string | Any name you choose for the real-world event. Items about the same event share a label; everything else gets a different one. |
| `on_topic` | boolean | `true` if the event is about AI models, software, dev tools or repos (the Relevance check's question) |
| `boundary_pair` | string, optional | A name shared by two Items that sit on either side of the topic line, such as AI regulation versus unrelated politics that mentions an AI company |

How to label:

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
| `--labels` | required | Path to the labelled set |
| `--t-match` | `0.75,0.8,0.85` | Grid for `match.t_match` |
| `--t-anchor` | `0.65,0.7,0.75` | Grid for `match.t_anchor` |
| `--relevance` | `-0.1,0,0.1` | Grid for `relevance.threshold` |
| `--publish-bar` | `0.8,1,1.2` | Grid for `publish.bar` |
| `--hot-presets` | `baseline,gentle,strict` | Named `hot.map_knots` presets |
| `--json` | off | Print JSON instead of a table |

The report lists, for each grid point:

- matching precision, recall and F1 (B-cubed over `story_label`) and the duplicate rate of Published
  Stories, against SC-003;
- Relevance check precision, recall and boundary-pair accuracy, against SC-007a;
- Published Stories per day, against SC-009 (10–25).

## 4. Apply

Write the chosen values to `settings`, one key at a time:

```sh
npx wrangler d1 execute lexer --remote --command "update settings set value='0.82' where key='match.t_match'"
```

Values are JSON, so `hot.map_knots` takes an array such as `'[[0,0],[2,0.35],[5,1.4],[6,1.5]]'`.
