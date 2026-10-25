# Options Challenge — 2026-10-25 (session 4b6b6070)

**Raw brief**: "what should i choose, another option is acceptable" (re: spec Q1 off-topic Items, Q2 RSS-only Hot score, specs/001-pipeline-core/spec.md)
**Finalizer**: Claude
**Challenger**: Codex gpt-6.1-sol, effort medium
**Log path**: .claude/debate-logs/4b6b6070-1c7b-43ac-9bce-f886c7579934-options-challenge.md

## Decision Brief
Q1: how to stop off-topic Items (mostly HN) from being Published. Q2: how a Story whose only Items come from lab RSS feeds (no activity data) gets a Hot score. Constraints: $3/mo Haiku cap, free embeddings already computed, Published can't be undone (Archive), Topic has exactly 4 values, logic testable offline, one operator.

## Option Set
- Q1: A embedding gate · B Haiku at summary time · C HN keyword allowlist · D hybrid (embedding gate + Haiku for the gray zone)
- Q2: A fixed RSS boost · B no boost · C boost for major labs only · D treat a post as activity, normalized by how often the feed posts

## Codex Challenge
- Q1 B: breaks "never Published" (Publish → un-Publish), spends cap on noise, and "off-topic" isn't a valid Topic. C: brittle, turns the operator into an editor. D: best ceiling, but two thresholds + paid path + cap-outage policy. A: free and deterministic, but similarity ≠ relevance; one centroid misses edge cases. Ranking A > D > C > B.
- Q2 C: prestige isn't momentum, newcomers lose out. D: rare ≠ important; sparse history gives extreme scores. B: honest, but lab posts wait. A: simple; must apply once per Item and be capped. Ranking bounded A > B > C > D.

## Top Options Stress Test
- Q1 A′ failure: an HN Story about a CEO's politics passes because it mentions an AI company; political negative examples might block AI-regulation Stories. Max/mean aggregation still undecided. D catches only the gray zone and costs Haiku. Fix: labelled boundary pairs in a held-out set, one explicit aggregation rule, spot-check new Published Stories at launch; Hide beats Pin beats gate.
- Q2 A′ failure: one vendor's product feed + corporate feed fake a second Source. B lowers this but buries lab posts. Fix: Items from the same publisher count once.
- A lone lab RSS Item lands slightly **below** the bar: an announcement proves it's fresh, not that it's trending. One corroborating Source, arriving 1–2 runs later after decay, should push it over.

## Revised Ranking
- Q1: A′ > D > C > B
- Q2: A′ (below bar) > B > C > D

## Final Recommendation
- **Q1 → A′**: free embedding relevance gate. Several positive reference groups (Models, Tools/software, Repos, AI Industry) plus negative groups (unrelated politics, general business, non-computing science). Scored per Story with one aggregation rule, re-checked each run. A gated Story keeps absorbing Items but can't be Published. Pin overrides the gate; Hide overrides everything. The threshold is configurable and calibrated on a labelled set that includes boundary pairs. Upgrade to D only if launch spot-checks show real errors.
- **Q2 → A′**: one uniform, capped "primary-source" contribution per new RSS Item, applied once on first sight, decaying like everything else, no per-lab multipliers. Feeds from the same publisher count once. A lone fresh lab Item lands slightly below the bar, so it needs one corroborating Source.

## Why Not The Alternatives
- Q1 B: Publishes before checking (breaks the Published rule), spends budget on noise. C: brittle and needs manual upkeep. D: good, but more parts than v1 needs; keep as the upgrade path.
- Q2 B: buries primary announcements. C: prestige bias, and one more list to maintain. D: rare posts get extreme scores from noise.

## Key Assumptions
- Embeddings are already computed for matching, so the gate costs nothing extra.
- HN, X and GitHub usually corroborate real lab releases within 1–2 runs (ADR-0003 relies on this too).
- Missing an isolated, uncorroborated lab announcement is acceptable at launch.
- Calibration labelling (~100+ Items) is done anyway for SC-003.
