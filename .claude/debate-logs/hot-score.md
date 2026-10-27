# Options Challenge — hot-score — 2026-10-25 (session 4b6b6070, /speckit-plan for 001-pipeline-core)

**Raw brief**: Choose the Hot score formula for Lexer Stories. Options: (A) per-Source z-score of velocity + log(Source count) × exponential decay, (B) HN-style gravity formula on normalized points, (C) rank-fusion of per-Source ranks with decay. Constraints: Sources have very different scales; must be explainable and testable; runs every 3h. (from docs/WORKFLOW.md step 3; Claude added D, percentile + noisy-OR)
**Finalizer**: Claude · **Codex**: gpt-6.1-sol, medium · **Log**: .claude/debate-logs/hot-score.md

## Codex Challenge
Choose a **bounded, additive hybrid of A and D**. Ranking: **hybrid > A > D > B > C**.

A fixed Publish bar can express consistent evidence strength; it cannot guarantee 10–25 newly Published Stories/day during every quiet or busy seven-day window. SC-009 requires replay calibration and monitoring, plus an explicit assumption about incoming relevant Stories. Daily quotas would change the decision.

| Option | Strongest upside | Major downside | Execution risk | What must be true |
|---|---|---|---|---|
| **A: robust z-score** | Measures unusual velocity against historical behaviour; logarithms and clipping limit outliers. A quiet run does not automatically promote its best Item. | Median/MAD can collapse to zero in sparse histories. Negative z-scores can make an additional Source reduce the Hot score; clipping can erase distinctions between exceptional Items. | Medium: sampling, dispersion floors and cold-start handling determine behaviour. The extra Source multiplier can double-reward corroboration. | Use nonnegative contributions, a dispersion floor, sufficient representative observations and explicit RSS treatment. |
| **B: gravity** | Easy to explain: normalized activity divided by an age penalty. A historical median offers some stability across daily volume changes. | “Points” mixes accumulated activity with velocity. Dividing by a near-zero median explodes; linear ratios remain outlier-sensitive. Story age can suppress an old repo’s genuine resurgence. | Medium: substantial exceptions are needed for Star snapshots, read-once X, RSS and late discovery. | Define points as eligible velocity evidence, floor baselines, cap contributions and replace Story-age gravity with evidence recency. These changes largely abandon vanilla B. |
| **C: reciprocal rank fusion** | Ignores incompatible activity units and limits the influence of extreme values. | A quiet Source’s best Item receives the same contribution as a busy Source’s exceptional Item. Fixed bar, relative meaning. Historical “normal level” is absent. | High product risk despite simple code: changing candidate counts, ties or outages changes scores without changing activity. | Source populations must be large and stable, and relative selection must be acceptable. Neither holds here. |
| **D: percentiles + noisy-OR** | Bounded, interpretable historical position; robust to extreme magnitudes. Historical percentiles are more stable than current-run ranks. | Percentiles discard magnitude: barely highest and vastly highest become similar. Ordinary observations still contribute substantial heat; noisy-OR saturates quickly. | Medium–high: sparse distributions produce coarse jumps, ties need rules, and pseudo-percentiles imply unsupported probability semantics. | Require adequate histories, shrinkage and a nonnegative mapping that suppresses weak evidence. Treat noisy-OR as a heuristic, not a probability. |

Twenty X accounts are **not** twenty observations per account. Some account histories will remain sparse beyond 14 days. Use account-specific defaults with gradual shrinkage toward observed history. Keep **normalization identity** separate from **Source identity**: account normalization does not automatically make each account a distinct Source; the spec lists the X Watchlist as one Source.

RSS needs no empirical distribution. In every option, its contribution must be explicit, uniform, one-time and capped by publisher. For D, an RSS pseudo-percentile just below the bar leaves diminishing headroom for corroboration; for C it has no natural position.

The hybrid:

1. **Define eligible velocity.** Use positive activity deltas divided by actual elapsed hours for repeated measurements, with fixed weights for HN points/comments. GitHub requires consecutive Star snapshots. X uses engagement/hour since posting, with a minimum age denominator. Define fresh first-sight estimates separately; never count GitHub’s existing stars as a snapshot delta. First sight beyond 72h contributes zero; subsequent positive deltas qualify.
2. **Normalize and bound.** Compare `log1p(velocity)` with a shrunk 14-day median and floored MAD; map the result monotonically into `[0, cap]`. Give zero velocity zero contribution. Freeze each contribution when observed so baseline changes cannot revive inactive Stories.
3. **Decay evidence independently.** Each contribution decays as `q × exp(-(now − evidence_time)/τ)`. Per Source, retain the strongest decayed Item contribution; RSS uses bounded contributions grouped by publisher. Sum across distinct Sources. Additional Sources already increase the Hot score; omit A’s multiplier.
4. **Calibrate RSS jointly with decay.** If RSS starts at `r < T`, corroboration after six hours must contribute at least `T − r·exp(-6/τ)`. Define qualifying corroboration explicitly; arbitrarily weak evidence cannot guarantee crossing.

Use evidence age, **neither first-Item age nor a global last-Bump reset**. Every required Bump still updates the timeline and lifetime, but a tiny delta cannot rejuvenate all historical heat.

Clipping and Source caps limit manipulation; correlated Sources remain a gaming risk. Test the pure function first with fixed clocks, sparse histories, retries, late discovery, decay and RSS corroboration. Keep Hide, Pin, Relevance check and persistent Published state outside the formula. No files changed.

## Top Options Stress Test
**Keep #1 first, provided its cap permits exceptional single-Source publication.** #2 remains second: a Source-count multiplier can amplify strong evidence through negligible corroboration; additive contributions make each Source earn its influence.

**(a) Caps and publication**

With threshold \(T\), ordinary contribution \(o\), and exceptional contribution \(e\), require:

- \(r<T\)
- \(r e^{-6/\tau}+o\ge T\)
- \(o<T\le e\le c\)

Start with **T = 1.0, r = 0.90, c = 1.50**, ordinary fresh evidence ≈ **0.35**, exceptional fresh evidence ≈ **1.40**. With \(\tau=24h\), RSS plus ordinary corroboration arriving six hours later scores \(0.90e^{-6/24}+0.35=1.051\). An exceptional contribution still scores 1.09 at six hours.

Define the monotone map explicitly; illustrative robust-z knots are `(0,0), (2,.35), (5,1.40), (6,1.50)`, interpolated and clamped. Validate those knots against recordings.

**900 HN points alone do not establish exceptional velocity**: age and observed growth matter. If “900 points always Publishes” is intended, that requires an additional absolute-activity rule, outside either velocity formula.

**(b) Decay and Bump**

Start with **τ = 24 hours**: half-life 16.6h; contributions retain 88%, 78%, and 5% after 3h, 6h, and 72h. The 72h matching window and seven-day inactivity lifetime serve different purposes.

A Bump updates last activity and records the event. It **never rejuvenates existing evidence**. New positive activity creates new evidence; repeated observations create none. Keep the strongest decayed evidence per Item, then per Source. RSS contributes once.

Neither formula guarantees 10–25/day. Replay recorded runs and calibrate threshold/map against **new Publications**, excluding Pins; recalibrate RSS alongside threshold changes.

**(c) Baseline drift**

Yes: an immediately adapting baseline can normalize away a genuine news surge. Start with a frozen, run-wide baseline using **[now−15d, now−24h)**: fourteen days excluding the latest day. This reduces surge contamination but temporarily over-scores sustained regime changes.

Use comparable velocity observations, consistent sampling, shrinkage toward defaults, and a MAD floor. Avoid letting repeatedly sampled popular Items dominate. Lagging is preferable initially to introducing another fast-adapting baseline. #2 has the same normalization weakness, compounded by its multiplier.

**(d) Minimal pure-function seams**

Epoch milliseconds and explicit configuration throughout; aliases below are immutable domain records:

```ts
eligibleEvidence(item: Item, history: readonly Snapshot[],
  now: number, cfg: Config): readonly Evidence[]

fitBaseline(samples: readonly VelocitySample[],
  prior: Baseline, now: number, cfg: Config): Baseline

contribution(e: Evidence, baseline: Baseline,
  cfg: Config): number

hotScore(evidence: readonly ScoredEvidence[],
  now: number, cfg: Config): number

publication(state: PublicationState, score: number,
  relevant: boolean, cfg: Config): PublicationDecision

advanceLifetime(state: LifetimeState, events: readonly ActivityEvent[],
  now: number, cfg: Config): LifetimeDecision
```

Vitest fixtures should cover the four inequalities, stale backfill, duplicate replay, Source/publisher deduplication, no Bump rejuvenation, and seven-day closure.

**Final ranking: #1 bounded additive hybrid; #2 robust-z × Source count.**

## Revised Ranking
Bounded additive hybrid > A (robust z × Source count) > D (percentile noisy-OR) > B (gravity) > C (rank fusion)

## Final Recommendation (Claude)
Adopt the bounded additive hybrid, with Codex's parameters as **starting values to be calibrated**:
- T = 1.0, r = 0.90, c = 1.50, τ = 24h.
- Map from robust z: (0,0), (2,0.35), (5,1.40), (6,1.50).
- Baseline window [now−15d, now−24h).
- Six pure functions: eligibleEvidence, fitBaseline, contribution, hotScore, publication, advanceLifetime.

No extra absolute-activity rule: a big HN-only Story with exceptional velocity already crosses T on its own (e ≥ T). Calibration replays recorded runs against 10–25 new Publications per day.

## Why Not The Alternatives
- **A:** the Source-count multiplier double-rewards weak corroboration.
- **D:** loses magnitude and saturates.
- **B:** mixes total points with velocity, and dividing by tiny medians blows up.
- **C:** scores are relative to the run, so a quiet day still Publishes its top Items.

## Key Assumptions
- Recorded Source responses exist for calibration (a task in the plan).
- X Watchlist is one Source, normalized per account.
- A Bump never refreshes old evidence.
