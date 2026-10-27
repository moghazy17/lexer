# Embeddings live in D1 and are compared exactly, not in Vectorize

Item→Story matching and the Relevance check use bge-m3 vectors. We store them as normalized float32 BLOBs in D1 and compare them exactly inside the pipeline Worker, using every Item from active Stories in the 72-hour window. We don't use Vectorize.

D1 stays the single source of truth. Items in the same run can match each other through an in-memory pool, and a repeated run reproduces the same decisions. Vectorize would be affordable at this scale. But its writes become searchable only after a delay, so we would need a reconciliation step for retries and same-run matching, and a second copy of state to keep in sync.

To limit chain drift, a similarity match also needs the Story's founding Item (its anchor) to clear its own threshold. The anchor only narrows what may join, so FR-011 still holds.

## Consequences

- One run compares ~300 new vectors against up to ~7,200. That needs a CPU and memory benchmark before launch (see the plan).
- Vectors of closed Stories older than 30 days are deleted to keep D1 small; Items are kept.
- We switch to Vectorize if the benchmark shows too little headroom, if we need search over a longer history, or if growth makes full scans costly. Switching needs a costed ADR and a recall check on the labelled set. Loading candidates is one store query that feeds the pure matcher, so the change stays local.

## Considered Options

- Vectorize: approximate, eventually consistent, an extra binding; cheap on Workers Paid
- D1 with stored per-Story averages: saves about 17% of the work, but the average drifts and forgets the founding event (clustering-store debate)
