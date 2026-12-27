# Relevance Check Requirements Checklist: Pipeline core

**Purpose**: Tests whether the requirements of the 2026-12-27 amendment (Haiku Relevance check) are complete, clear and consistent
**Created**: 2026-12-27
**Feature**: [spec.md](../spec.md), [plan.md](../plan.md) (amendment), [ADR-0011](../../../docs/adr/0011-haiku-for-the-relevance-check.md)
**Audience and depth**: reviewer, standard depth, before `/speckit-tasks`

## Budget caps and fallbacks

- [x] CHK001 Is it stated that the check and summaries share one cap, with its amount and period? [Completeness, Spec §FR-029]
- [x] CHK002 Is the fallback at the cap defined separately for checks and for summaries, without ambiguous wording? [Clarity, Spec §FR-029, §FR-018h]
- [x] CHK003 Is it defined what happens when the cap stops a re-check of a Story that Haiku already rejected? [Conflict, Spec §FR-018e, §FR-018h]
- [x] CHK004 Is the ledger rule for calls with an unknown billing outcome applicable to checks? [Coverage, Spec §FR-033b]
- [x] CHK005 Is the number of paid calls limited per run and per Story? [Completeness, Spec §FR-018c, §FR-018e]
- [x] CHK006 Is a way to stop paid checks without a deploy specified, with its effect on Stories? [Gap, Spec §FR-018c]
- [x] CHK007 Is the expected monthly cost documented with its basis? [Assumption, Spec §Assumptions]

## Failure handling

- [x] CHK008 Are "no answer", "refused" and "unusable" each defined, with different outcomes? [Clarity, Spec §FR-018g]
- [x] CHK009 Is a missing key classified for both holding and alerting? [Ambiguity, Spec §FR-018g, §FR-018j]
- [x] CHK010 Is a time limit for all checks in a run specified, and what happens to Stories past it? [Gap, Spec §FR-018c]
- [x] CHK011 Is the outcome of a held Story whose Hot score falls below the bar defined? [Edge Case, Spec §Edge Cases]
- [x] CHK012 Are the start, end and counting rules of the outage alert measurable? [Measurability, Spec §FR-018j]
- [x] CHK013 Are requirements for a run that stops halfway through the checks defined? [Recovery, Spec §FR-018f, §FR-037]
- [x] CHK014 Is precedence between Hide, Pin, the verdict and the bar unambiguous? [Consistency, Spec §FR-018b]

## Migration and rollout

- [x] CHK015 Is the order of migration, deploy and settings changes documented, with who approves each? [Completeness, Plan §Rollout]
- [x] CHK016 Is it documented that the running version works with the new schema, and how to roll back? [Recovery, Plan §Rollout]
- [x] CHK017 Is it stated which check result the existing columns keep? [Consistency, data-model.md §stories]
- [x] CHK018 Is lowering the minimum bar tied to passing SC-007a, including what happens if it fails? [Gap, Spec §SC-007a]

## Acceptance criteria

- [x] CHK019 Is the SC-007a sample large enough in both groups to measure 85% and 10%? [Measurability, Spec §SC-007a]
- [x] CHK020 Is it stated which labels may prove SC-007a and which may only be used for tuning? [Clarity, Spec §Assumptions]

## Privacy and Source terms

- [x] CHK021 Is every field sent to Haiku listed, with a size limit? [Completeness, Spec §FR-018d]
- [x] CHK022 Is it stated whether X author handles, which appear in X link paths, may be sent? [Gap, Spec §FR-018d, §FR-007a]
- [x] CHK023 Are Items with removed or cleared text excluded, and is a Story with no text left covered? [Edge Case, Spec §FR-018d, §FR-007b]
- [x] CHK024 Is it stated that no reader data is involved? [Coverage, Spec §FR-040, Constitution VII]
- [x] CHK025 Is untrusted Item text covered by a requirement? [Security, Spec §FR-018d]

## Resolutions

| Items | Resolution |
|---|---|
| CHK002 | FR-029: "that model" was ambiguous after the amendment; it now names the fallback model |
| CHK003 | FR-018h: an earlier rejection by Haiku stands. The weaker free check can't overturn it |
| CHK006, CHK010 | FR-018c: 2-minute limit per run; a limit of 0 turns the checks off and holds new Stories |
| CHK009 | FR-018j: a missing key counts as asked without an answer |
| CHK018, CHK019 | SC-007a: at least 30 off-topic Stories in the sample; the bar stays at 99 until it passes |
| CHK021, CHK022, CHK023 | FR-018d: link paths at most 80 characters, no path for links to X; a Story with no text left is held and not asked about |
| Others | Already covered by the referenced sections |
