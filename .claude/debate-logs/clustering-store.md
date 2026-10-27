# Strategy Debate — clustering-store — 2026-10-25 (session 4b6b6070, /speckit-plan for 001-pipeline-core)

**Raw brief**: Store embeddings for Item→Story matching in D1 (brute-force cosine over a 72h window) or Cloudflare Vectorize? Constraints: a few hundred new Items per run, $16/month, two Workers, simplicity principle. (from docs/WORKFLOW.md step 3)
**Finalizer**: Claude · **Codex**: gpt-6.1-sol, medium · **Log**: .claude/debate-logs/clustering-store.md

## Topic
Where bge-m3 vectors live and how candidates are found, for both grouping and the Relevance check.

## Claude v1
D1 with brute-force comparison against Story-level stand-ins: each Story's average vector plus its 3 newest Item vectors, for Stories with an Item in the last 72h. Vectors stored as normalized float32 BLOBs in their own table, keyed by Item and model version. Embedded text = title + first ~500 chars of excerpt. Items from the same run are matched against an in-memory list that is updated as they are assigned. Vectorize rejected: index writes show up late (breaks same-run matching and safe retries), needs time filters, and is a second source of truth.

## Codex v1
**Codex v1: choose D1 embeddings and exact cosine in the pipeline Worker for v1, subject to a representative performance benchmark.** This best fits Constitution II/VIII and FR-011/037. No files changed.

The strongest reasons:

- **One authoritative state.** Embeddings, Item assignments, and Story state stay in D1. Vectorize adds asynchronous index mutations alongside database writes, requiring reconciliation and protection against incomplete search results after retries. [Vectorize upserts](https://developers.cloudflare.com/api/resources/vectorize/subresources/indexes/methods/upsert/)
- **Same-run matching is straightforward.** Load the recent candidate vectors once; process Items in a stable order; immediately add each assigned Item to the in-memory candidates. Later Items can match it without waiting for index visibility.
- **Exact, inspectable decisions.** Compare eligible Item vectors, aggregate scores per Story using a documented rule—my starting choice is maximum Item similarity—and apply deterministic tie-breaking. Exact link/repo/model matching runs first across all active Stories, independently of the 72h similarity window.
- **Relevance needs no vector database.** Keep the small positive/negative reference set locally. Cache each Item’s reference-comparison results, then recompute each Story’s aggregate every run. Version references and scoring rules so configuration changes invalidate caches. “Free” means no additional model inference for unchanged embeddings; reference changes and embedding generation still consume resources.
- **Cost does not disqualify Vectorize.** Its Paid allocation includes 50 million queried dimensions monthly and 10 million stored dimensions. It is affordable at this scale and would preserve two deployables; my objection is additional consistency work. [Pricing](https://developers.cloudflare.com/vectorize/platform/pricing/)

The main risk is **Worker performance**. At 300 new Items/run, 24 runs contain roughly 7,200 vectors: about 28 MiB as packed float32, but approximately **2.2 billion coordinate comparisons per run** before exact-match shortcuts. That deserves measurement. Workers have 128 MB memory; a three-hour Cron has a 15-minute execution ceiling. [Limits](https://developers.cloudflare.com/workers/platform/limits/)

Store normalized float32 BLOBs, avoid retaining JSON number arrays, index the eligibility timestamp, and measure decoding, peak memory, CPU, and total run duration. Indefinite embedding retention also needs a storage forecast.

Repeatability requires more than deterministic cosine: persist the run’s cutoff and configuration versions, use a stable processing order, enforce unique Item identities, checkpoint assignments, and resume committed decisions after crashes under the run lock.

I would switch to Vectorize when representative benchmarks show inadequate headroom, forecast growth makes scans costly, or wider-history search becomes a real requirement. Require a costed ADR and measured retrieval recall first. Keep local candidates for same-run Items and pending index mutations.

The boundary should separate retrieval from domain decisions:

```ts
interface CandidateReader {
  find(vector: Vector, window: Window): Promise<Candidate[]>;
}

decideMatch(item, candidates, storyState, policy): MatchDecision;
checkRelevance(itemScores, references, policy): RelevanceResult;
```

Candidates carry Item identity, Story identity, timestamp, and vector/model version. Pure code applies eligibility, exact cosine, Story aggregation, thresholds, and ties. D1 initially returns the complete window; Vectorize could later return candidates for exact reranking. That swap preserves the interface, but approximate retrieval changes completeness guarantees and must pass the labelled matching benchmark.

## Claude -> Codex Critique
- **Strongest:** one source of truth, in-memory same-run matching, safe retries via a frozen run cutoff and versioned config, retrieval kept separate from decisions.
- **Weakest:** max Item similarity lets a Story drift along a chain: one loosely related Item hooks unrelated later Items.
- **Missing:** what text gets embedded, model versioning on re-embed, and whether vector storage grows forever.

## Codex -> Claude Critique

**Strongest:** D1, normalized float32 BLOBs, versioned embeddings, and immediate in-memory updates fit the constitution’s simplicity requirement. Defining embedding text closes a real omission. Story-level evidence also challenges my weakest assumption: one highly similar Item does not necessarily establish a coherent Story.

**Weakest:**

- **The claimed reduction is modest and conditional.** 6,000 versus 7,200 comparisons saves about 17%; singleton Stories gain nothing if duplicate representatives are removed. Measure total loading, decoding and matching cost across a run.
- **A centroid needs an acceptance rule.** Taking the maximum across centroid and recent Items preserves chain-drift. Requiring centroid agreement reduces that risk but can reject legitimate coverage of different aspects of one event.
- **Three recent Items can forget the defining event.** Repeated near-duplicate coverage can dominate both those representatives and the centroid.
- **The centroid’s window matters.** A lifetime centroid introduces evidence outside FR-011’s 72-hour window. A rolling centroid needs expiry handling and can still drift gradually.
- **Vectorize’s visibility concern supports deferral, not categorical rejection.** A durable assignment ledger plus an in-memory overlay could address same-run visibility. The question is whether that additional machinery earns its cost.
- Configurable CPU allowances do not establish that the workload fits the launch budget; benchmark before relying on them.

**Missing:** deterministic ordering and tie-breaking; representative updates after retries and Admin Merge; precise window timestamps; embedding failures; and model/preprocessing migration without comparing incompatible vectors. Dropping old vectors also needs reconciliation with closed-Story backlinks, relevance recalculation and replay requirements.

## Codex v2

Keep **D1 plus exact comparisons**, but withdraw **maximum Item similarity as the sole acceptance rule**.

My recommended starting rule uses **recent evidence plus a stable Story anchor**:

1. Apply canonical link/repo/model matching first, respecting Story closure.
2. For each eligible Story, calculate `m`, the maximum similarity against its Items inside the frozen 72-hour window.
3. Calculate `a`, similarity against a fixed anchor: the founding Item’s embedding. Persist its identity; do not replace it after every assignment.
4. Accept only when `m ≥ T_match` **and** `a ≥ T_anchor`. Among qualifying Stories, choose the greatest `m`, with a stable Story-ID tie-break. Otherwise create a Story.

For singleton Stories, both comparisons use the same vector. Calibrate `T_match` and a generally looser `T_anchor` on labelled examples; numeric cosine cutoffs without measurements would be invented precision. Exact identity matches bypass these semantic gates.

This directly limits the “one bad Item becomes a hook” failure: that Item cannot independently admit increasingly unrelated successors. It remains a heuristic, with a concrete downside: an unrepresentative founding Item can cause duplicates.

**I would not persist centroids initially.** They smooth paraphrases but obscure distinct events and change whenever membership changes. Compare the anchored rule against max-only and max-plus-rolling-centroid during calibration, including chronological drift sequences and legitimate multi-angle coverage. The anchor adds historical evidence beyond the recent window, so record that policy explicitly in the spec and an ADR before implementation.

Use constitutional **bge-m3**, version the model and text recipe, and retain vectors initially. Preserve `CandidateReader` / `decideMatch` / `checkRelevance`, checkpoints and same-run updates. Reconsider Vectorize only after measured quality, runtime and cost justify it.

## Claude v2
I accept Codex's points. The average-vector saving is small, and the average can drift or forget the founding event. Adopt the anchored rule:
- Exact link, repo or model match comes first.
- Otherwise, accept a Story only if the max similarity to its Items in the 72h window m ≥ T_match **and** similarity to the founding Item a ≥ T_anchor.
- Pick the highest m; break ties by Story id.

No stored averages. Vectors are kept, versioned by model and text recipe. On FR-011: the anchor only narrows matching (it can reject, never admit), so FR-011 still holds. The plan records it, with no spec change. Thresholds come from calibration on the labelled set, not invented numbers.

## Final Synthesis (Claude)
- **Storage:** D1 holds the vectors (float32 BLOB, normalized, with model version). Comparison is exact, in the pipeline Worker. Candidates are Items from active Stories in the frozen 72h window, plus an in-memory overlay for the current run.
- **Decision rule:** exact identity, then (m ≥ T_match ∧ a ≥ T_anchor), then stable tie-break; otherwise a new Story.
- **Interfaces:** `CandidateReader` (D1, swappable), pure `decideMatch`, pure `checkRelevance`.
- **Before relying on it:** benchmark CPU and memory on ~7.2k vectors. Record the decision as ADR-0007, with the conditions for switching to Vectorize.

## Unresolved Disagreements
- Codex wants the anchor recorded in the spec as well. Claude says the plan and ADR are enough, because the anchor only narrows matching.
- Whether to compare the anchor against a rolling average during calibration: keep it as a calibration experiment only.

## Recommendation
D1 with exact cosine and the anchored acceptance rule. Vectorize only after a benchmark or recall failure, via a costed ADR.

## Confidence
High on D1 vs Vectorize. Medium on the anchored rule until it is calibrated.

## Protocol Summary
8 stages completed.
1. **Claude v1:** D1, Story stand-ins (average + 3 newest), Vectorize rejected over consistency.
2. **Codex v1:** D1, exact cosine, max similarity, checkpoints, and the retrieval/decision split; flagged the CPU benchmark.
3. **Claude critique:** max-only allows chain drift; embedding text and versioning missing.
4. **Codex critique:** the average-vector saving is ~17%, the average drifts, the 3 newest forget the founding event, Vectorize was deferred rather than truly ruled out.
5. **Claude v2:** adopts Codex's anchor.
6. **Codex v2:** anchor = founding Item, two thresholds, no stored averages.
7. **Synthesis:** D1, exact cosine, anchored rule, benchmark, ADR-0007.
8. **Recommendation** and confidence.

The key disagreement was chain drift. Claude's average vector and Codex's max-only rule both had it. Critique in both directions produced a third option, the founding-Item anchor, which neither side proposed at first.
