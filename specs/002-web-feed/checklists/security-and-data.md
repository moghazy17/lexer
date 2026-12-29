# Security and Data Checklist: Web feed

**Purpose**: Check that the requirements for admin access, Merge and migration, failure handling, privacy and Source terms are complete and clear, before tasks are written
**Created**: 2026-12-27
**Feature**: [spec.md](../spec.md), [plan.md](../plan.md)

Claude ticked an item only where the documents answer it. "Added" marks a gap this check found and closed.

## Admin access

- [x] CHK001 Is it specified who counts as the Admin, and that every admin address and action is covered? [Completeness, Spec §FR-024]
- [x] CHK002 Is the behaviour defined when sign-in settings are missing or can't be checked? [Exception, Plan §Admin]
- [x] CHK003 Is the difference between an invited tester and the Admin explicit? [Clarity, Plan §Admin]
- [x] CHK004 Are requests triggered from other websites addressed? [Coverage, Spec §FR-025]
- [x] CHK005 Is the refusal the same whatever the reason, so it reveals nothing? [Clarity, contracts/routes.md]
- [x] CHK006 Is it specified how long an Admin sign-in stays valid? [Gap] Added to FR-024
- [x] CHK007 Can "refused" be measured for every admin address? [Measurability, Spec §SC-006]

## Merge and shared database

- [x] CHK008 Are all conditions for refusing a Merge listed, and the same in the spec and the data model? [Consistency, Spec §Edge Cases, data-model.md]
- [x] CHK009 Is the outcome defined for everything a Merge touches: Items, Bumps, identities, Pin, "Previously" link, Headline, Published time? [Completeness, data-model.md]
- [x] CHK010 Is the overlap of a Merge with a pipeline run defined in both directions? [Coverage, Spec §FR-031, research R5]
- [x] CHK011 Are repeated and simultaneous actions addressed? [Edge Case, Spec §Edge Cases]
- [x] CHK012 Is recovery from a wrong Merge described, given that there is no undo? [Recovery, Spec §FR-032]
- [x] CHK013 Is it specified that the migration only adds things, so the deployed pipeline keeps working before and after it? [Gap] Added to data-model.md
- [x] CHK014 Are migration numbers and the order of migration and deploy defined? [Dependency, AGENTS.md]

## Failure handling

- [x] CHK015 Is the reader's experience defined when the database can't be read? [Exception, Spec §Edge Cases]
- [x] CHK016 Do the caching rules agree with the 1-minute limit for Hide, in the worst case too? [Consistency, Spec §FR-005, research R3]
- [x] CHK017 Is it specified how the Admin learns that the site is down? [Gap] Added as FR-036
- [x] CHK018 Are empty, out-of-range and malformed addresses defined for every kind of page? [Coverage, contracts/routes.md]

## Privacy (Constitution VII)

- [x] CHK019 Are the allowed cookies and third-party requests listed exactly? [Clarity, Spec §FR-023]
- [x] CHK020 Is it specified what happens to testers' email addresses after launch? [Gap] Added to FR-033
- [x] CHK021 Are Cloudflare's own short-lived request logs covered by the privacy page's content? [Gap] Added to FR-023
- [x] CHK022 Is it clear that the action log holds no personal data? [Completeness, data-model.md]

## Source terms (Constitution VI)

- [x] CHK023 Is "never show copied article text" specific about excerpts, titles and X posts? [Clarity, Spec §FR-003, §FR-014]
- [x] CHK024 Is the display of removed Items defined? [Edge Case, Spec §Edge Cases]
- [x] CHK025 Is it specified how a site owner asks for a removal? [Completeness, Spec §FR-022]
- [ ] CHK026 Do Feature 1's links-only Headlines agree with "no text of X posts"? [Conflict, Spec §FR-003] **Open.** When no summary can be written, the pipeline uses the longest Item title as the Headline. For a Story with an X Item, that can be the post's own text. The fix belongs in `apps/pipeline`, so the pipeline track makes it (Admin's decision, 2026-12-28).

## Notes

- CHK026 affects no reader today, because nothing is Published. It must be settled before step A10 Publishes Stories.
