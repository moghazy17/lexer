# Tracked repo activity strengthens existing evidence without adding a Source

GitHub Search discovers Items independently. A repo fetched only because another Source linked it supplies Star snapshots, but is not another independent mention (FR-014).

Store that distinction in `items.tracked_only`. Tracking-only activity uses the GitHub normal level and can replace a weaker contribution from a Source whose Item links the same repo. It never adds another contribution or counts as a new Source for summary rewrites. When several Sources link the repo, use the strongest contribution, breaking ties by Source id. A later Search result permanently establishes independent GitHub discovery.

Migration 0003 marks existing GitHub Items as tracking-only because earlier runs did not record discovery provenance. Their activity remains usable; only future Search results establish independent discovery. This avoids granting corroboration without evidence, at the cost of temporarily withholding it from earlier Search discoveries that cannot be identified from stored data.
