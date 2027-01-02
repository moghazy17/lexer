# Feature Specification: Pipeline core

**Feature Branch**: `001-pipeline-core`
**Created**: 2026-10-25
**Status**: Draft
**Input**: User description: "Feature 1 "Pipeline core" for Lexer. Use GLOSSARY.md terms exactly and respect docs/adr/*. Every 3 hours, fetch Items from the v1 Sources (Hacker News, Hugging Face trending models + daily papers, lab RSS feeds, X Watchlist via official API, GitHub Search API with Star snapshots). Group Items into Stories (same link/repo/model, else embedding similarity within 72h), compute Hot score (velocity relative to the Source's normal level, how many Sources mention it, recency decay, Pin override), mark Stories Published above a minimum Hot score, summarize Published Stories with Haiku (Headline, 2-sentence summary, Topic, key names) and re-summarize only when 2+ new Sources join, apply Bump and 7-day Story lifetime rules, degrade on budget caps, alert the Admin after 3 consecutive Source failures. Out of scope: website, Digests, Channels."

## Clarifications

### Session 2026-10-25

Decided through an options challenge (Codex as challenger, Claude as finalizer). Log: `.claude/debate-logs/4b6b6070-1c7b-43ac-9bce-f886c7579934-options-challenge.md`.

- Q: How are off-topic Items kept from being Published? → A: Each Story gets a free Relevance check. Its meaning is compared with reference examples of what belongs (Models, Tools/software, Repos, AI Industry) and what doesn't (unrelated politics, general business, science unrelated to computing). The check is re-run each run. A Story that fails it keeps absorbing Items but cannot be Published. Pin overrides the check; Hide overrides everything. No paid model is used for relevance in v1.
- Q: How does a Story whose only Items come from lab RSS feeds get a Hot score? → A: Each new RSS Item adds one uniform, capped contribution. It is applied only the first time the Item is seen, decays with recency like everything else, and has no per-lab multipliers. RSS Sources from the same publisher count once. The contribution is calibrated so that a lone fresh lab RSS Item lands slightly below the minimum bar: one corroborating Source, arriving within 1–2 runs, pushes it over.
- Q: Should X Items' activity be re-checked between runs, given the $5/month cap? → A: No. X Items are read once. Their velocity is engagement per hour since posting, compared with that account's normal level.
- Q: How are old Items handled when Lexer first sees them (first run, new Source)? → A: An Item first published more than 72h before Lexer first sees it is stored and grouped, but its existing activity and the first-sight RSS contribution add nothing to Hot scores. Activity that rises between later runs still counts, so an older repo that suddenly goes viral is still caught (ADR-0006).
- Q: Which Hacker News Items are fetched? → A: The top stories list (up to 500). An Item is stored once it has 20 or more points (a configurable floor) and is skipped until then.
- Q: Should the Admin be alerted when the pipeline itself stops running? → A: Yes. A check that does not depend on a run completing sends an alert when no run has completed in 9 hours, repeats that alert every 9 hours while the stall lasts, and sends one recovery notice when the next run completes.
- Q: How many Stories should be Published per day? → A: 10–25 per day. The minimum bar is calibrated to this target.

### Session 2026-10-25 (requirements checklist)

Resolutions for `checklists/budget-sources-privacy.md` (CHK001–CHK045), applied below. The Headline definition in `GLOSSARY.md` was updated for links-only mode.

### Session 2026-12-27 (Haiku Relevance check)

Replaces the free Relevance check chosen on 2026-10-25. On 316 labelled Items it rejected only 41% of off-topic ones; Haiku rejected about 74% (`docs/PLAYBOOK.md`, step A9). See ADR-0011.

- Q: Which Stories does Haiku check? → A: Only unpublished Stories at or above a check bar, which the Admin can set below the minimum bar. That lets the check run in production before anything is Published.
- Q: When is a Story checked again? → A: When an Item joins it after a failed verdict, or when the check's wording changes. Otherwise the verdict is kept.
- Q: What happens when Haiku is down? → A: The Story is held and asked again next run.
- Q: What happens when the $3 cap is reached? → A: The free check decides for the rest of the month, so Lexer keeps Publishing.
- Q: Is the SC-007a target kept? → A: Lowered to 85% rejected and 10% lost, measured on fresh labels.

### Session 2026-12-29 (private summaries, playbook step A10)

Approved by the Admin on 2027-01-01. No summary has ever been written in production, a Story can be Published before it has a Headline, and failed summaries are retried without a limit.

- Q: How are real summaries tested while nothing is Published? → A: Runs write Private summaries for unpublished Stories that passed Haiku's check, highest Hot score first, until a total the Admin sets (30 for this test) is reached. The normal total is 0, which turns them off.
- Q: How are the fallback model and links-only mode tested on real Stories? → A: In a separate trial on 10 of the same Stories. Its results are shown beside the Haiku versions and never stored with the Story.
- Q: What if a Story crosses the bar and no summary can be written in that run? → A: It is Published with a links-only Headline, which costs nothing. If it has no usable Item title (for example, only X posts), it is held until a Headline is written.
- Q: How often is a summary retried? → A: Two unusable answers from Haiku, then two from the fallback, then no more until 2 or more new Sources join. Outages and caps don't count, but a run stops asking a model after 3 calls in a row without an answer.
- Q: What must the test show before the bar comes down? → A: SC-008a, judged by the Admin.

### Session 2027-01-01 (Finds first)

Approved by the Admin on 2027-01-01. The Admin's goal for Lexer: a developer scrolls, finds a new tool, skill or workflow, saves it and uses it. The Relevance check only asks whether a Story is about tech. On 120 Stories the Admin labelled by interest, it rejected 36% of the unwanted ones. Evidence: research R16.

- Q: What is Lexer mainly for? → A: Finds. Big news stays, but only the biggest, below the Finds. Everything else is not Published.
- Q: Does a Find have to be trending? → A: No. All 7 Stories the Admin would save were below the bar of 1. Finds get their own rule (FR-018m).
- Q: What about fake repos? → A: A Safety check comes first (FR-018n). Of 120 GitHub repos scored, 42 were flagged by Haiku, and it missed at least 8 more.
- Q: What does a summary of a Find say? → A: What it is, what a developer can do with it, and how to start.
- Q: What happens to the scope rules of 2026-12-25 and SC-007a? → A: Replaced. Funding, policy and lawsuits are Published only as Big news that affects developers' work. SC-007b replaces SC-007a.
- Q: What happens to Private summaries (Session 2026-12-29)? → A: Kept. They are written for Stories that pass the new checks, so they come after them.

Where the two sessions of 2027-01-01 and their requirements (FR-018k to FR-018r, FR-022a to FR-022e, FR-025a to FR-025c, SC-007b, SC-007c, SC-008a) disagree with older text, they win. In particular, the free check no longer decides (FR-018g, FR-018h), the check bar is gone (FR-018c, FR-019), Pin doesn't override the Safety check (FR-018b), and SC-001 counts from the run that selects a Story.

### Session 2027-01-01, second part (decided for the Admin)

The Admin asked to stop labelling and to have Claude decide, with advice from Codex, GLM, Gemini and Claude Sonnet (research R17). These answers replace the earlier ones of this date.

- Q: How are the best Finds chosen? → A: By Haiku's score once it has read the README or model card, with a minimum of 55 and a limit per Source. No bonus for stars: fake repos buy them.
- Q: How is quality proven without the Admin's labels? → A: Lexer first runs in private for a week: it selects and summarizes as if live and Publishes nothing. Two models from different companies review every selected Story, and the Admin looks at one day's list and says yes or no (SC-007b). This shows that Finds are usable, not that they match the Admin's taste.
- Q: How does Lexer learn the Admin's taste later? → A: From what the Admin hides or keeps on the admin page. That is a later step on Track 2.
- Q: What about research papers? → A: At most 2 a day. The Admin marked 12 of 17 as off-topic.

Vocabulary follows `GLOSSARY.md`. Binding decisions: ADR-0001 (Cloudflare), ADR-0002 (Haiku summaries), ADR-0011 (Haiku Relevance check), ADR-0003 (official X API, $5/month), ADR-0005 (permitted Sources only), ADR-0006 (GitHub Search API + Star snapshots).

## User Scenarios & Testing *(mandatory)*

The "users" of this feature are the readers who will later see its output (through Feature 2 onward) and the Admin who runs Lexer. This feature produces the Published Stories every later feature reads.

### User Story 1 - Fresh Items from every v1 Source (Priority: P1)

Every 3 hours, Lexer fetches new Items from each v1 Source and records each Item's current activity (points, comments, stars, likes, reposts) so that later steps can see what is rising. Sources: Hacker News, Hugging Face trending models, Hugging Face daily papers, each lab and vendor RSS feed, the X Watchlist, and GitHub repos found through the Search API (plus repos mentioned in Items from other Sources) with a Star snapshot each run.

**Why this priority**: Nothing else works without Items. On its own it already gives the Admin a growing, deduplicated record of what each Source surfaced.

**Independent Test**: Run one ingest against recorded Source responses; verify that each Source produced Items, that no Item is stored twice across two runs, and that a Star snapshot exists for every tracked repo.

**Acceptance Scenarios**:

1. **Given** all Sources respond normally, **When** an ingest run starts, **Then** new Items from every Source are stored with their link, Source, first-seen time and current activity.
2. **Given** an Item was already stored by an earlier run, **When** the same Item is fetched again, **Then** no duplicate Item is created and its latest activity is recorded alongside the earlier values.
3. **Given** a GitHub repo created in the last 7 days, or a repo linked from an Item of another Source, **When** a run completes, **Then** that repo's star count for this run is saved as a Star snapshot.
4. **Given** one Source fails or times out, **When** the run continues, **Then** every other Source is still fetched and processed in that run.

---

### User Story 2 - Items grouped into Stories (Priority: P1)

Items about the same real-world event or thing are grouped into one Story. Items that share the same link, the same GitHub repo or the same Hugging Face model always join the same Story. Otherwise, an Item joins an existing Story when its meaning is close enough to that Story's Items from the last 72 hours; if no Story is close enough, it starts a new Story.

**Why this priority**: The Story is the unit readers see. Wrong grouping produces duplicates or mixed-up Stories, which is the most visible failure of the product.

**Independent Test**: Feed a labelled set of real Items (known groupings) through the matcher and compare the resulting Stories to the labels.

**Acceptance Scenarios**:

1. **Given** an HN Item and an X Item link to the same URL (ignoring tracking parameters and trivial URL differences), **When** they are processed, **Then** both belong to one Story.
2. **Given** an Item mentions a GitHub repo or Hugging Face model that already belongs to an active Story, **When** it is processed, **Then** it joins that Story.
3. **Given** two Items with different links describe the same model release within 72 hours, **When** they are processed, **Then** they belong to one Story.
4. **Given** an Item similar to a Story whose newest Item is older than 72 hours, **When** it is processed, **Then** it does not join that Story through similarity alone.
5. **Given** a Story has had 7 days with no activity, **When** an Item about the same thing arrives, **Then** a new Story is created that links back to the old Story.

---

### User Story 3 - Hot score and Published Stories (Priority: P1)

Each run, every active Story gets a Hot score combining: how fast its Items are rising compared with each Source's normal level, how many distinct Sources mention it, and how recent it is (older Stories decay). A Pinned Story stays at the top regardless of its Hot score. A Story whose Hot score crosses the minimum bar becomes Published; Stories below the bar are kept but never shown.

**Why this priority**: The Hot score decides what readers see and in what order. Without it, every Item would be shown.

**Independent Test**: Give the scoring rules fixed activity histories and assert ordering, Publish decisions and decay, with no network or storage involved.

**Acceptance Scenarios**:

1. **Given** two Stories with the same raw activity, one from a Source whose normal level is low and one from a Source whose normal level is high, **When** Hot scores are computed, **Then** the Story from the low-baseline Source scores higher.
2. **Given** two otherwise identical Stories, **When** one is mentioned by three Sources and the other by one, **Then** the three-Source Story scores higher.
3. **Given** a Story with no new activity, **When** successive runs pass, **Then** its Hot score falls over time.
4. **Given** a Story is Pinned by the Admin, **When** Stories are ordered, **Then** it sorts above every un-Pinned Story regardless of Hot score, and is treated as Published.
5. **Given** a Story's Hot score crosses the minimum bar, **When** the run finishes, **Then** the Story is Published; **Given** its Hot score later falls below the bar, **Then** it stays Published (it remains in the Archive).
6. **Given** a Story about unrelated politics or general business, **When** its Hot score crosses the bar, **Then** it fails the Relevance check and is not Published; it keeps absorbing Items and is checked again only when a new Item joins it.
7. **Given** a Pinned Story that fails the Relevance check, **When** Stories are ordered, **Then** it is still Published and sorts at the top.
8. **Given** a fresh Item from a lab RSS feed with no other Source, **When** Hot scores are computed, **Then** the Story scores just below the minimum bar; **When** a second, independent Source mentions it in the next 1–2 runs, **Then** it crosses the bar and is Published.
9. **Given** an RSS Item is fetched again in a later run, **When** Hot scores are computed, **Then** its RSS contribution is not applied a second time.
10. **Given** the same announcement appears in two RSS Sources from the same publisher, **When** Hot scores are computed, **Then** they count as one Source.
11. **Given** a Story hidden by the Admin, **When** its Hot score crosses the bar, **Then** it is not Published, but it still absorbs matching Items so the same thing does not reappear as a new Story.
12. **Given** an on-topic Story crosses the bar, **When** the run finishes, **Then** it was checked by Haiku and Published in that same run.
13. **Given** a Story already has a verdict and nothing new joined it, **When** later runs pass, **Then** Haiku is not asked again and nothing is spent.
14. **Given** Haiku cannot be reached, **When** an unchecked Story crosses the bar, **Then** it is held, the run completes, and the next run asks again.
15. **Given** the Haiku cap is reached, **When** an unchecked Story crosses the bar, **Then** the free check decides.
16. **Given** the minimum bar is 99 and the check bar is 1, **When** a Story scores 1.2, **Then** its verdict is stored and it is not Published.
17. **Given** a Pinned or hidden Story, **When** a run finishes, **Then** Haiku is not asked about it.

---

### User Story 4 - Summaries for Published Stories (Priority: P2)

When a Story is first Published, Lexer writes its Headline, a 2-sentence summary, its Topic (Models, Tools, Repos, Security or Industry) and its key names (models, companies, people, repos involved). It writes them again only when 2 or more new Sources have joined the Story since the last summary.

**Why this priority**: Summaries make Stories readable, but Published Stories with Item links already have value, and the budget fallback depends on this being separable.

**Independent Test**: Publish a Story against a recorded summarizer response; verify fields, then add one new Source (no re-summary) and a second new Source (re-summary).

**Acceptance Scenarios**:

1. **Given** a Story is newly Published, **When** the run finishes, **Then** it has a Headline, exactly 2 sentences of summary, one Topic from the fixed set, and a list of key names.
2. **Given** a summarized Story gains Items from one new Source, **When** the run finishes, **Then** its summary is not rewritten.
3. **Given** a summarized Story gains Items from 2 or more Sources that were not part of it at the last summary, **When** the run finishes, **Then** the summary is rewritten and the new-Source count resets.
4. **Given** a Story gains new Items from Sources it already had, **When** the run finishes, **Then** no new summary is written.
5. **Given** the summarizer is asked to write about a Story, **When** its input is assembled, **Then** the input contains only titles, excerpts, README or model-card heads and top comments, never full copied article text.
6. **Given** the summarizer returns output that is malformed or uses a Topic outside the fixed set, **When** the result is checked, **Then** it is rejected and the Story is retried on the next run (falling back per User Story 5 if still failing).
7. **Given** Lexer is not live, **When** a run selects a Story, **Then** the Story has a Private summary and is not Published.
8. **Given** Lexer is not live and the day's limits are reached, **When** later runs pass that day, **Then** no more Private summaries are written.
9. **Given** a Story with a Private summary crosses the bar, **When** it is Published, **Then** it keeps that summary, and it is rewritten only if 2 or more new Sources have joined since.
10. **Given** more Stories cross the bar than a run may summarize, **When** the run finishes, **Then** every Published Story has a Headline, and the rest of each summary follows in a later run.
11. **Given** a Story whose only Items are X posts crosses the bar and no model can write, **When** the run finishes, **Then** it is not Published, and it is Published in the first run that writes its Headline while it is still eligible.
12. **Given** Haiku and then the fallback model each gave 2 unusable answers for a Story, **When** later runs pass, **Then** no model is asked again until 2 or more new Sources join it.

---

### User Story 5 - Graceful degradation on budget caps (Priority: P2)

Every paid dependency has a monthly cap. When the Haiku cap ($3/month) is reached, summaries fall back to the free fallback model; if that is unavailable too, Published Stories get a Headline and Item links only. When the X cap ($5/month) is reached, the X Watchlist is skipped until the next calendar month. The pipeline never fails because a cap is hit.

**Why this priority**: The budget is a hard limit (Constitution V); without this, Lexer either overspends or stops.

**Independent Test**: Simulate each cap being reached and check that the run completes with the expected fallback behaviour.

**Acceptance Scenarios**:

1. **Given** the Haiku monthly cap is reached, **When** a Story is Published, **Then** it is summarized by the fallback model and the run completes.
2. **Given** both Haiku and the fallback model are unavailable, **When** a Story is Published, **Then** it is Published with a Headline and its Item links, and is marked as awaiting a summary.
3. **Given** Stories were summarized in fallback or links-only mode, **When** Haiku budget is available again and the Story is still active, **Then** it is re-summarized by Haiku.
4. **Given** the X monthly cap is reached, **When** later runs occur in the same month, **Then** X is not called, other Sources run normally, and X resumes in the next month.
5. **Given** any cap is reached, **When** it happens for the first time that month, **Then** the Admin gets one alert naming the cap.

---

### User Story 6 - Bump and Story lifetime (Priority: P2)

A Story that keeps getting new Items or new activity is Bumped, which refreshes its Hot score and adds the Bump to its Bump timeline. A Story can be Bumped until it has had 7 days with no activity; after that it is closed, and the same thing trending again starts a new Story that links back to the old one.

**Why this priority**: Prevents both duplicate Stories for an ongoing event and immortal Stories that never leave the feed.

**Independent Test**: Drive a Story through activity and inactivity sequences with a controlled clock and check Bump entries and closure.

**Acceptance Scenarios**:

1. **Given** an active Story gains a new Item or rising activity, **When** a run finishes, **Then** the Story is Bumped: its last-activity time moves forward and the Bump is added to its Bump timeline.
2. **Given** a Story's activity is unchanged, **When** a run finishes, **Then** it is not Bumped.
3. **Given** a Story has had 7 full days with no activity, **When** a run finishes, **Then** it is closed and can no longer be Bumped.
4. **Given** a closed Story, **When** new matching Items arrive, **Then** they form a new Story that links to the closed one.

---

### User Story 7 - Admin alerts on Source failures (Priority: P3)

When a Source fails 3 runs in a row, the Admin gets an Admin alert on the private Admin alert destination naming the Source and the last error. When the Source recovers, the Admin gets one recovery notice. The Admin is also alerted when a run fails, when a paid Source spends money and stores 0 new Items, and when the pipeline stays stalled.

**Why this priority**: Without alerts, a silently broken Source quietly makes the feed worse; but the pipeline works without this.

**Independent Test**: Simulate a Source failing for 1, 2, 3 and 4 consecutive runs, then recovering; count alerts. Fail a run, expire a lease, spend on X with 0 new Items, and stall the pipeline past 9 and 18 hours.

**Acceptance Scenarios**:

1. **Given** a Source has failed 2 runs in a row, **When** it fails a third time, **Then** exactly one Admin alert is sent to the Admin.
2. **Given** an alert was sent, **When** the Source keeps failing, **Then** no further alert is sent for that same failure streak.
3. **Given** a Source in a failure streak succeeds, **When** the run finishes, **Then** the streak resets and one recovery notice is sent.
4. **Given** a Source fails once and then succeeds, **When** runs continue, **Then** no alert is sent.
5. **Given** no run has completed for 9 hours (the schedule stopped, or every run crashed early), **When** the check runs, **Then** one stall alert is sent; **When** the stall lasts another 9 hours, **Then** the stall alert is sent again; **When** a run next completes, **Then** one recovery notice is sent.
6. **Given** a run throws or its lease expires, **When** the run is marked failed, **Then** the Admin gets one Admin alert naming the run id, the stage and the redacted error.
7. **Given** a failed run, **When** the same slot is retried and fails again, **Then** a new Admin alert is sent; **When** the watchdog ticks again on that already failed run, **Then** no further alert is sent.
8. **Given** consecutive runs fail, **When** each run is marked failed, **Then** each failure sends its own Admin alert.
9. **Given** a paid Source spent money in a run and stored 0 new Items, **When** the run finishes alerting, **Then** the Admin gets one Admin alert naming the Source, the amount spent in that run and the run id; **Given** nothing was spent, the Source was skipped, or at least one Item was new, **Then** no such alert is sent.

---

### User Story 8 - Finds first (Priority: P1)

A developer opens Lexer and mostly sees things they can use or learn from: tools, agent skills, workflows, models they can run, hands-on articles. The few biggest news Stories follow. They never see opinion pieces, gossip or fake repos.

**Why this priority**: it is what Lexer is for. Without it, the feed is another list of trending links.

**Independent Test**: run the checks on recorded real Stories, labelled by the Admin as Save, Big news or No, plus recorded real and fake repos. Compare what would be Published with the labels.

**Acceptance Scenarios**:

1. **Given** a free agent skill from a trusted repo with a Hot score of 0.05, **When** a run finishes, **Then** it is checked and can be Published, although it isn't trending.
2. **Given** an opinion piece about AI with a Hot score of 2, **When** a run finishes, **Then** it is not Published.
3. **Given** a serious security hole in widely used software, **When** it crosses the minimum bar, **Then** it is Published as Big news.
4. **Given** 3 Big news Stories were selected today, **When** a fourth crosses the bar, **Then** it waits, unless the Admin Pins it.
5. **Given** a repo that poses as a known project, from an 11-day-old account, with 660 stars and no forks, **When** a run finishes, **Then** it fails the Safety check and is not Published.
6. **Given** a real but brand-new project that fails the Safety check, **When** it gains forks and followers while the Story is active, **Then** it is checked again and can pass.
7. **Given** a Find is summarized, **When** its Items say how to start, **Then** the summary says what it is, what a developer can do with it and how to start; **When** they don't, **Then** the summary leaves that out and invents nothing.
8. **Given** more Finds pass than a day's limit, **When** a run finishes, **Then** the best ones are Published and the rest can still be Published later while they are new.

---

### Edge Cases

- **Backfill**: on the first run, or when a Source is added, its back catalogue is stored without flooding the feed (FR-008a).
- **Cold start**: a Source has too little history to know its normal level. A default normal level per Source is used until enough history exists.
- **Overlapping or missed runs**: a run still going when the next is due must not run twice in parallel; a missed run is simply skipped, and the next run covers the gap.
- **Repeated run**: re-running the same run (e.g. after a crash) must not duplicate Items, Bumps, summaries or alerts.
- **Source returns nothing new**: counts as success, not failure.
- **Source returns partial or malformed data**: valid Items are kept; the Source counts as failed for the run only if no valid data came back (FR-034). If more than half the records are malformed, it is recorded in the run record but not alerted.
- **X Item seen once**: its engagement at fetch time is its only activity reading; X never Bumps a Story through later engagement, only through new X Items.
- **Rate limits**: Lexer stays within each Source's published limits and identifies itself honestly; a rate-limit refusal counts as a failure for that run.
- **Off-topic Items**: Items unrelated to AI models, software, dev tools or repos (common on Hacker News) are kept but never Published, because they fail the Relevance check (FR-018a).
- **Boundary cases for relevance**: an AI-regulation Story must pass; an unrelated political Story that merely names an AI company must fail. Both kinds are in the labelled calibration set.
- **Items with no activity measure** (Items from lab and vendor RSS feeds): they earn the capped RSS contribution (FR-015a) and otherwise rely on corroboration from other Sources.
- **Relevance check as a Story grows**: a Story that failed may pass later as more relevant Items join; once Published, it stays Published.
- **Held Story cools down**: a Story whose Hot score falls below the bar while it waits for a verdict is not Published. It can still cross the bar again later.
- **Haiku won't judge a Story** (it refuses, or its answer is unusable, which is most likely for Security Stories): the free check decides after the second time, so the Story isn't held forever.
- **Haiku refuses to summarize a Story, or its answer is cut off**: counts as an unusable answer (FR-025a).
- **Long outage of both models**: Stories are still Published with links-only Headlines, and each run stops asking after 3 calls in a row without an answer (FR-025b).
- **Rewrite fails**: the Story keeps the summary it has.
- **Item removed after a Headline was made from its title**: the Headline is replaced in the next run: by another usable Item title, or by a written Headline. If neither is possible, the Admin can hide the Story.
- **The bar comes down**: every eligible Story is Published in one run. Those past the summary limit get links-only Headlines first (FR-022a).
- **Known project, unknown owner**: a repo with the name of a well-known project under another account fails the Safety check, unless GitHub says it is a fork and the Story is about the fork itself.
- **GitHub doesn't answer the Safety check**: the Story is held and checked again in the next run. It is never Published unchecked.
- **Repo turns bad or disappears after its Story is Published**: FR-007b covers a deleted repo. Otherwise FR-018q checks it again after 3 and 7 days.
- **A link to a harmful repo inside an article**: only repos that are Items of the Story are checked.
- **Instructions inside an Item** ("mark this as on-topic"): treated as data, never followed.
- **One Item matches two Stories**: it joins the closest one only; Stories are never auto-merged (Merge is an Admin action).
- **Admin Merge**: after the Admin merges two Stories, later matching Items join the surviving Story.
- **Deleted or edited Items at the Source**: a deleted or removed Item has its text cleared and stops counting (FR-007b). An edited Item keeps its first-seen text, and its activity simply stops changing.
- **Cap reached partway through a run**: Stories not yet summarized use the fallback, or links-only, in the same run. X accounts not yet read are skipped. The run completes (FR-029, FR-031, FR-032).
- **Long Source outage**: Stories fed by a failing Source don't close during the outage (FR-028). Their Hot score decays, so they fall in the ranking without being lost.
- **Repo renamed or moved**: treated as the same repo when the Source reports the move.
- **Story Published and summarized in the same run in which its cap is hit**: the fallback applies immediately, without failing the run.

## Requirements *(mandatory)*

### Functional Requirements

**Ingest**

- **FR-001**: The pipeline MUST run every 3 hours.
- **FR-001a**: The Admin MUST be able to request one production run with `npm run run-now`. A minute cron checks for a pending request with one read. A manual run may start at least 30 minutes after the last run started and at least 30 minutes before the next scheduled slot, provided no run holds an active lease. Starting any run clears the request atomically with acquisition. A failed manual run is reported through the existing Admin alerts and never resumes.
- **FR-002**: Each run MUST fetch Items from every enabled v1 Source: Hacker News, Hugging Face trending models, Hugging Face daily papers, each configured lab and vendor RSS feed, the X Watchlist, and the GitHub Search API (repos created in the last 7 days, sorted by stars).
- **FR-002a**: From Hacker News, the pipeline MUST read the top stories list (up to 500) and store an Item only once it has at least 20 points. The floor MUST be configurable without a code change. An Item below the floor is not stored and is checked again in later runs while it stays on the list.
- **FR-003**: The pipeline MUST read Sources only through official APIs or published feeds, MUST NOT scrape HTML pages (including github.com/trending), MUST identify itself with an honest User-Agent, and MUST stay within each Source's published rate limits (listed per Source in `research-sources.md` §2).
  - An "official API" is an endpoint the Source operator serves for programmatic use on its own API host, used within its published limits and terms. That includes public endpoints the operator does not list in its reference docs, such as the HF trending sort. It never includes HTML pages.
  - The User-Agent names the product, its version and a contact URL (e.g. `LexerBot/1.0 (+https://lexer.news/about)`).
  - RSS feeds are read at most once per run, using conditional requests (ETag / Last-Modified).
- **FR-004**: The X Watchlist MUST be a curated list of at most about 20 accounts that the Admin can change without a code change.
- **FR-005**: The set of lab and vendor RSS feeds MUST be configurable without a code change; labs without a feed are not covered directly. Any Source MUST be possible to disable without a code change, for example if its terms or API access change. A disabled Source is not fetched.
- **FR-006**: Each run MUST save a Star snapshot for every GitHub repo found by the Search API and for every GitHub repo linked from an Item of another Source.
- **FR-007**: The pipeline MUST store each Item once, keyed by its Source and Source-specific identity, and record its activity each time it is seen.
- **FR-007a**: Stored Source data MUST be minimal:
  - Item text is limited to the title and an excerpt of at most 1,000 characters.
  - An author handle is stored only for X Items, where it is needed for normalization. HN usernames and commenter names are not stored.
  - Raw activity records hold only numeric activity fields, never text or user fields.
- **FR-007b**: When a later read reports that an Item was deleted or removed at its Source (e.g. HN `deleted`/`dead`, or an X post reported missing), or the Admin reports a deletion, the Item's title and excerpt MUST be cleared within one run. The Item MUST stop counting toward any Hot score, and its Story keeps its other Items. X Items, which are read once, MUST have their text cleared 30 days after their Story closes; the link, id and activity numbers remain.
- **FR-008**: The pipeline MUST re-check the activity of Items belonging to active Stories so that rising activity can be measured between runs. X Watchlist Items are the exception: they MUST be read once only, and their velocity is their engagement per hour since posting, compared with that account's normal level.
- **FR-008a**: An Item first published more than 72 hours before Lexer first sees it MUST be stored and grouped, but its activity at first sight and any first-sight RSS contribution MUST NOT count toward a Hot score. Activity that rises between later runs MUST still count.
- **FR-009**: A failure in one Source MUST NOT prevent other Sources from being fetched and processed in the same run.
- **FR-009a**: Each Source request MUST time out after 20 seconds. A transient error (network error, 5xx, or 429 with a `Retry-After` of 60 seconds or less) MUST be retried once within the run. A Source whose fetch has not finished within 3 minutes MUST be treated as failed for that run.

**Grouping**

- **FR-010**: Items that share a canonical link (tracking parameters and trivial differences removed), the same GitHub repo, or the same Hugging Face model MUST be placed in the same active Story.
- **FR-011**: Otherwise, an Item MUST join the most similar active Story whose Items from the last 72 hours are similar in meaning above a set threshold, or else start a new Story.
- **FR-011a**: If an Item cannot be embedded in a run (the model fails, or the daily free allowance in FR-031a is used up), it MUST still be matched by identity (FR-010). Otherwise it MUST wait unassigned and be retried in later runs. After 3 runs without an embedding it starts its own Story. The free check treats that Story as not relevant until an embedding exists; Haiku can still check it.
- **FR-012**: The pipeline MUST NOT merge two existing Stories automatically.
- **FR-013**: Items matching a closed Story MUST start a new Story that links back to the closed Story.

**Hot score and Publishing**

- **FR-014**: Each run MUST compute a Hot score for every active Story from: velocity of its Items' activity relative to each Source's normal level, the number of distinct Sources mentioning it, and recency decay.
- **FR-015**: Each Source's normal level MUST be derived from that Source's own recent history, so Sources with very different scales (points, stars, likes) are comparable.
- **FR-015a**: Each new Item from a lab or vendor RSS feed MUST add one uniform, capped contribution to its Story's Hot score. It is applied once, the first time the Item is seen, and decays with recency. There are no per-lab multipliers. The contribution MUST be calibrated so that a lone fresh RSS Item lands slightly below the minimum bar.
- **FR-015b**: RSS Sources from the same publisher MUST count as one Source, both for the RSS contribution and for the distinct-Source count.
- **FR-016**: Pinned Stories MUST be ordered above all un-Pinned Stories regardless of Hot score and MUST be treated as Published. This feature stores `pinned` and the Hot score; the ordering is applied in the Hot feed only (Feature 2, FR-006 and FR-008).
- **FR-017**: A Story MUST become Published when its Hot score reaches the minimum bar and FR-018b allows it; Published MUST NOT be revoked by a later lower Hot score.
- **FR-018**: Stories hidden by the Admin MUST NOT be Published or summarized, but MUST keep absorbing matching Items.
- **FR-018a**: Before a Story can be Published, it MUST pass the Relevance check. Claude Haiku judges whether the Story's central subject is AI, dev tools, open source or security (ADR-0011). A Story that fails keeps absorbing Items but is not Published. The scope rules are:
  - On-topic: funding, policy, lawsuits and business of AI companies; privacy, surveillance and internet law; outages of developer or cloud services.
  - Off-topic: gossip; opinion posts about AI; maths, retro computing and hardware hobby posts, unless they are about software or AI; general news, politics, science and consumer gadgets.
- **FR-018b**: Precedence MUST be: Hide over everything, then Pin over the Relevance check and the bar, then the Relevance check over the bar.
- **FR-018c**: Haiku MUST be asked only about active Stories that are not Published, Pinned, hidden or merged, and whose Hot score is at or above the check bar. The check bar never takes effect above the minimum bar. A run MUST ask about at most 40 Stories (configurable), highest Hot score first, and for at most 2 minutes; the rest wait for the next run. A limit of 0 turns the checks off: Stories without a verdict are held.
- **FR-018d**: The check MUST receive only the titles, excerpts (at most 500 characters each), link hosts and paths (at most 80 characters), and Source names of at most 5 of the Story's Items. For links to X only the host is sent, because the path holds the author's handle. Removed Items and Items with cleared text are left out; a Story with none left is held without asking. Item text MUST be treated as data, never as instructions.
- **FR-018e**: The score, the time and the version of the check's wording MUST be stored with the Story before the Publish decision that uses them. A stored verdict MUST be reused until an Item joins the Story after a failed verdict, or the version changes. Changing the pass mark MUST re-judge stored scores without asking Haiku again.
- **FR-018f**: A Story that crosses the bar and passes MUST be Published in the same run. Waiting for a verdict MUST NOT fail or block the run. A resumed run MUST NOT ask again about a Story whose verdict is already stored.
- **FR-018g**: When Haiku gives no answer (error, timeout, missing key), the Story MUST be held and asked again in the next run while it is still at or above the check bar. When Haiku refuses or its answer is unusable twice for the same Story and version, the free check MUST decide for that Story, within the limit in FR-018h.
- **FR-018h**: When the Haiku cap refuses a check, the free check MUST decide in that run. Such a decision MUST be recorded as made by the free check, and an unpublished Story MUST be asked about again once budget is available. Refused checks don't count towards the limit in FR-018c. The free check MUST NOT overturn an earlier rejection by Haiku: that Story stays unpublished until Haiku passes it.
- **FR-018i**: The free check compares the Story's meaning with positive and negative reference examples and combines its Items' results by one fixed rule. It MUST still be computed each run.
- **FR-018j**: After 3 runs in a row in which Haiku was asked but gave no answer for any Story, the Admin MUST get one Admin alert, and one recovery notice when an answer comes back. A missing key counts as asked without an answer. Runs that asked nothing don't change the count.
- **FR-018k**: The Relevance check MUST sort each Story into exactly one of three: a Find, Big news, or neither. A Story that is neither fails.
  - A Find is something a developer can use or learn a skill from: a tool, library, agent skill, prompt, workflow, model they can run, hands-on write-up, clear explanation or course, or research with a method they can apply.
  - Big news is a major model launch, a serious security hole or breach in software developers rely on, or a big change to a service, licence, price or law that affects their work.
  - Neither: opinion, complaints, predictions, gossip, drama, company money stories, general news and discussion threads.
- **FR-018l**: Every new Story MUST be checked once within a day of its creation, whatever its Hot score, within the limits in FR-018c. This replaces the check bar. Stories that fail the Safety check are not sent to Haiku. For a Story about a repo or a model, the check MUST also receive the head of its README or model card, at most 1,500 characters.
- **FR-018m**: A Find MUST be selected without having to reach the minimum bar. Among the Finds that pass all checks and score at least 55, the highest score goes first; the newest wins a tie.
  - At most 20 Finds are selected per UTC day, spread over the day's runs, so one run can't use them all. Fewer is fine: the limit is never filled with lower scores.
  - At most 12 a day come from one Source, and at most 2 from Hugging Face daily papers.
  - A Story about which Haiku can't say what a developer could do with it, from the text it has, is not a Find.
  - A Find not selected within 72 hours of its creation is no longer considered, unless a new Item joins it.
  - Every number here MUST be configurable without a code change.
- **FR-018n**: Each Story with a GitHub repo MUST pass the Safety check before it is selected, Pinned or not. It fails when Haiku flags it as unsafe, when its README gives a password for a download or asks the reader to turn off security software, or when at least 2 of these signs are true:
  - the owner's account is less than 90 days old;
  - the repo has 100 stars or more but at most 2 forks;
  - the owner has at most 3 followers;
  - its README, read in full up to 50,000 characters, sends the reader to an installer or archive that is not on the repo's own GitHub releases or a known package registry.
  - The limits MUST be configurable without a code change. Every repo of the Story's remaining Items is checked, and the worst result counts. If one can't be read, the Story is held.
  - A Story that failed on signs MUST be checked again once a day while it is active and less than 7 days old. In the run in which it passes, it is considered even if it is older than 72 hours. Haiku's unsafe flag stands until an Item joins or the check's wording changes.
  - Only the signs and the result are stored, never the owner's profile. Lexer never tells readers that a repo is safe.
- **FR-018o**: Big news MUST reach the minimum bar and a minimum importance score from Haiku. At most 3 are selected per UTC day (configurable), the most important first. Age doesn't matter: a Story can become Big news when it crosses the bar later. Daily limits count a Story by why it was selected, whatever the Admin does to it afterwards.
- **FR-018p**: The result (Find, Big news or neither) MUST be stored with the Story, so that the feed can show Finds above Big news. The order itself belongs to Feature 2, which needs its own amendment.
- **FR-018q**: The signs of a Published repo MUST be checked again 3 and 7 days after Publishing. If it fails, the Story MUST be hidden and the Admin MUST get one Admin alert naming it. The Admin can unhide it, and it is then not checked again.
- **FR-018r**: One setting MUST decide whether Lexer is live. While it is not, selection works as in FR-018m to FR-018o, but nothing is Published, not even Pinned Stories. Going live Publishes only Stories selected from then on; a Story that is Pinned at that time is selected again. The default is not live.
- **FR-019**: The minimum bar, the check bar, the pass mark for Haiku's score, the check limit per run, the free check's threshold, the reference examples and the RSS contribution MUST be configurable without a code change.
- **FR-020**: Items in Stories below the bar MUST be kept but never shown.
- **FR-021**: Hot score, Story matching, Bump/lifetime rules, the Publish threshold and the budget-cap fallback MUST be testable on their own, without storage, network or an LLM (Constitution II).

**Summaries**

- **FR-022**: When a Story is first Published, it MUST get a Headline (neutral, not clickbait, separate from Item titles), a 2-sentence summary, exactly one Topic from {Models, Tools, Repos, Security, Industry} and a list of key names, written by Claude Haiku (ADR-0002). Key names MUST be limited to models, companies, repos and public figures that are named in the Story's Items.
- **FR-022a**: A Story MUST have a Headline at the moment it becomes Published, whatever the reason, including Pin. If no summary was written in that run (limit, time, cap, outage or unusable answers), it MUST get a links-only Headline.
- **FR-022b**: A links-only Headline MUST come from the title of an Item that still has its text and is not an X post. A placeholder such as "Story links" MUST NOT be used. If no title qualifies, the Story MUST be held and a summary requested in each run, within FR-025a and FR-025b. It is Published in the run that writes its Headline, if it is still eligible.
- **FR-022c**: While Lexer is not live (FR-018r), every selected Story MUST get a Private summary.
  - It is written by Haiku only, never by the fallback model or in links-only mode, with the same input, checks and limits as any other summary.
  - A Private summary MUST NOT Publish a Story or change its Hot score, its verdict or its Bumps.
  - If the Story is Published later, its Private summary becomes its summary, and FR-023 counts new Sources from the time it was written.
- **FR-022d**: The Admin MUST be able to run a trial that writes the fallback and links-only versions of chosen real Stories next to their Haiku version. The trial MUST NOT change any Story. Its use of the fallback model counts toward FR-031a, and its results stay on the Admin's machine.
- **FR-022e**: The summary of a Find MUST say what it is and what a developer can do with it, and how to start when its Items say so. It has 2 or 3 sentences. Every other summary keeps exactly 2.
- **FR-023**: A Story's summary MUST be rewritten only when 2 or more Sources that were not part of the Story at its last summary have joined it.
- **FR-024**: The summarizer MUST receive only Item titles, excerpts, README or model-card heads and top comments, and the output MUST NOT copy article text.
  - Size limits: excerpts at most 1,000 characters; README and model-card heads at most 1,500 characters; at most 3 top comments of at most 300 characters each.
  - Commenter usernames MUST be removed.
  - README heads come from the GitHub REST API, model-card heads from the Hugging Face API, and top comments from the Hacker News API. Pages are never scraped.
- **FR-025**: Summarizer output MUST be validated (all fields present, Topic in the fixed set, number of sentences as in FR-022e); invalid output MUST be rejected and retried in a later run, within FR-025a.
- **FR-025a**: Retries MUST be capped per Story. Output that fails validation, is refused by the model or is cut off is an unusable answer.
  - After 2 unusable answers from Haiku, the fallback model is asked. After 2 from the fallback model, no model is asked again. A Private summary stops after Haiku's 2.
  - The counts reset only when 2 or more new Sources join the Story, or the wording of the summary request changes.
  - A fallback summary written because Haiku's answers were unusable is not upgraded under FR-030. One written because of a cap or an outage is.
- **FR-025c**: The check for copied text MUST ignore product and repo names, version numbers and commands. When an answer fails validation, Haiku MUST be asked once more in the same run and told what was wrong. Both calls together count as one unusable answer if the second fails too. This is the one exception to "once per model per run" in FR-025b.
- **FR-025b**: An error or a timeout is not an unusable answer and doesn't use up the cap in FR-025a. After 3 calls in a row to one model without an answer, the run MUST stop asking that model. A Story is asked about at most once per model per run.
- **FR-026**: Summaries MUST be in English.

**Bump and lifetime**

- **FR-027**: A Story MUST be Bumped when it gains a new Item or its Items' activity rises, refreshing its Hot score and adding the Bump to its Bump timeline.
- **FR-028**: A Story with 7 days without activity MUST be closed and MUST NOT be Bumped again. A Story MUST NOT be closed in a run in which any Source that contributed Items to it failed. Its Hot score still decays normally: no new evidence means no new heat.

**Budget caps**

- **FR-029**: Haiku spend, for the Relevance check and summaries together, MUST be capped at $3 per calendar month (UTC). A call MUST be refused when its estimated cost would take the month's spend above the cap. Refused summary calls fall back to the free fallback model; refused checks follow FR-018h. If the fallback model is unavailable, the Story MUST be Published with a links-only Headline and Item links and marked as awaiting a summary, or held under FR-022b. "Unavailable" means the call errors or times out, its output fails validation once in this run, or the Workers AI daily allowance is used up (FR-031a).
- **FR-029a**: A run MUST request at most 40 summaries (configurable). Stories past the limit wait for the next run, highest Hot score first; those Published meanwhile have a links-only Headline (FR-022a).
- **FR-030**: Stories summarized in fallback or links-only mode MUST be re-summarized by Haiku once budget is available again, if they are still active, highest Hot score first and within the limits in FR-029a and FR-025a. A Story that closes while waiting keeps its fallback or links-only summary.
- **FR-031**: X spend MUST be capped at $5 per calendar month (UTC), including one-time account lookups. An account read MUST be refused when its estimated cost would take the month's spend above the cap. From then on, X is skipped until the next month. Accounts not read in the run where the cap is hit are simply skipped.
- **FR-031a**: Workers AI use (embeddings and fallback summaries) MUST stay within its free daily allowance, counted per UTC day. Fallback summaries MUST stop when 80% of the daily allowance is used. Embeddings MUST stop when 95% is used; the affected Items are handled by FR-011a. Lexer never pays Workers AI overage.
- **FR-032**: Reaching a cap MUST NOT fail the run.
- **FR-033**: The Admin MUST be alerted once per month per cap when that cap is reached. Early warnings (e.g. at 80% of a cap) are out of scope for v1.
- **FR-033a**: At the first run of each UTC month, every cap MUST reset, X resumes, open cap alerts close without a message, and waiting summary upgrades start (FR-030).
- **FR-033b**: Each run MUST report the monthly ledger totals for Haiku and X and the day's Workers AI use. Before each paid Haiku or X call, the D1 ledger MUST already include its estimated cost. X may reserve the worst case for one account's lookup and post read together. The ledger MUST replace the estimate with actual cost when known, including zero for a confirmed free call. It MUST retain the estimate for any request with an unknown billing outcome, including when the Worker stops before correction. Cap decisions MUST include those estimates.

  For X, a response with a first error object and no returned resources is a confirmed free call, and any unrecognized response keeps its estimate.

**Failure alerts**

- **FR-034**: The pipeline MUST track consecutive failed runs per Source. Definitions:
  - A Source **fails** in a run when it returns no valid data: an error, a timeout per FR-009a, a rate-limit refusal, or only malformed records.
  - A run that returns any valid record, or nothing new, is a **success**.
  - A valid empty response from any Watchlist account counts as a successful X read. X records account request errors and unexpected response diagnostics in the run record even on success.
  - If X stops reading the Watchlist at its unknown-charge limit, the Source fails unless it read at least one valid post.
  - A Source **skipped** because of a budget cap or because it is disabled is neither: its streak is unchanged.
  - Each lab RSS feed is its own Source for failures and alerts. The same-publisher rule (FR-015b) applies only to scoring.
- **FR-035**: On a Source's 3rd consecutive failure, the Admin MUST receive exactly one alert naming the Source and its last error; on the first success after an alerted streak, one recovery notice. The error text MUST be at most 300 characters, with secrets removed (tokens, keys, webhook URLs).
- **FR-035b**: All alerts and notices raised in one run MUST be sent as a single message. If many Sources fail at once, the Admin gets one message listing them, not one per Source.
- **FR-035a**: A check that does not depend on a run completing MUST send the Admin an Admin alert when no run has completed for 9 hours, MUST repeat that stall alert every 9 hours while no run has completed, and MUST send one recovery notice when the next run completes.
- **FR-035c**: Every run that becomes failed MUST raise one Admin alert naming the run id, the stage and the redacted error (at most 300 characters). This MUST cover a thrown failure and a lease expired by the watchdog. The alert MUST be queued atomically with the status change. If the run was already marked failed, a later finish MUST NOT alert again. Watchdog ticks MUST NOT re-alert the same failed run. A same-slot retry that fails again is a new failure and MUST alert. After a thrown failure the pipeline MUST try to deliver pending Admin alerts at once; delivery trouble MUST NOT hide or replace the original error, which MUST still be rethrown. Consecutive failed runs MUST each alert.
- **FR-035d**: When a paid Source (today: X) spent money in a run and stored 0 new Items, the pipeline MUST raise one Admin alert naming the Source, the amount spent in that run and the run id. The alert MUST repeat on each such run. There MUST be no such alert when nothing was spent, when the Source was skipped, or when at least one Item was new. Per-run spend MUST include confirmed charges only, including charges recorded before a fetch failure. A resumed run MUST carry those charges forward without counting them again or duplicating the alert.
- **FR-036**: Alerts MUST go only to the private Admin alert destination, never to readers.
- **FR-036a**: If the alert destination cannot be reached, the alert MUST stay pending and be retried at the next run or watchdog check. A failed alert MUST NOT fail the run, and MUST NOT be counted as sent.

**Operations**

- **FR-037**: Runs MUST be safe to repeat: re-running MUST NOT duplicate Items, Stories, Bumps, summaries or alerts. A run that stops partway MUST leave every stage either fully applied or not applied. The next run for that slot, or the next scheduled run, MUST complete the remaining work, and Items fetched but not yet stored are fetched again.
  - Summarizing has a six-minute wall-clock budget to keep the run within its 15-minute limit; deferred Stories are summarized in the next run (SC-005).
- **FR-038**: Two runs MUST NOT process at the same time.
- **FR-039**: Each run MUST record what it did per Source (Items fetched, new Items, errors) and how many Stories were created, Bumped, checked (asked, answered; and for every Story at or above the check bar in that run, including reused verdicts: passed, failed, held, or decided by the free check), Published, held for a Headline and summarized. Summaries MUST be counted by mode, with Private summaries apart, and rejected ones by reason. Run records, stored errors and alerts MUST NOT contain secrets.
- **FR-040**: This feature MUST NOT collect, store or process any reader data. It reads only public Source content. Constitution VII's reader-data rules therefore don't apply here; they apply from Feature 3 onward.
- **FR-041**: After a run is successfully marked completed, the pipeline MUST send one GET to the optional `HEARTBEAT_URL` secret with a short timeout. It MUST NOT ping on a failed run or when the lease was not acquired. A missing secret MUST be skipped quietly. A monitor failure MUST be logged with the URL redacted and MUST NOT fail the run.

### Key Entities

- **Source**: a place Lexer pulls from (HN, HF trending models, HF daily papers, each lab RSS feed, X Watchlist, GitHub Search). Has a normal level, a consecutive-failure count, an enabled flag and (for RSS) its publisher.
- **Item**: one raw link or message fetched from a Source. Has a link, Source, Source identity, title, excerpt, first-seen time, an activity history, and the Story it belongs to.
- **Star snapshot**: a GitHub repo's star count at one run; consecutive snapshots give the repo's velocity.
- **Story**: a group of Items about one real-world thing. Has Hot score, Published state, Pinned and hidden state, last-activity time, closed state, optional link to the earlier Story it replaces, Headline, summary, Topic, key names, relevance verdict (score, time, version, and whether Haiku or the free check decided), summary mode (Haiku, fallback, links-only), unusable answers per model and the Sources present at its last summary.
- **Bump timeline**: the dated list of every Bump a Story has had, shown later on its Story page.
- **Watchlist**: the curated X accounts Lexer reads.
- **Budget cap**: monthly limit and spend so far for each paid dependency (Haiku, X).
- **Run record**: what one ingest run did, per Source.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A Story becomes Published within 3 hours (one run) of its Hot score crossing the bar, unless it fails the Relevance check or is held because Haiku gave no answer or no Headline could be made (FR-022b).
- **SC-002**: At least 95% of scheduled runs complete each week, even when one or more Sources fail and including periods when a cap is reached.
- **SC-003**: On a hand-labelled set of at least 100 real Items, at least 90% are placed in the right Story, and fewer than 5% of Published Stories are duplicates of another active Story.
- **SC-004**: Monthly spend never exceeds $3 for Haiku (Relevance check and summaries) or $5 for X, as recorded in Lexer's spend ledger. Provider invoices agree with the ledger within 10% each month. Workers AI overage is $0; on the day a cap is hit, Stories are still Published.
- **SC-005**: Every Published Story has a Headline and Item links; at least 95% have a full summary (Headline, 2-sentence summary, Topic and key names, from Haiku or the fallback model) within one run of being Published, outside cap periods.
- **SC-006**: The Admin hears about a broken Source within 3 completed runs of it starting to fail (9 hours when no run is missed; missed runs are covered by the watchdog), with no repeated alerts for the same streak; a failed run is reported when it is marked failed; a paid Source that spent money and stored 0 new Items is reported for that run; a stopped pipeline is reported within 9 hours of the last completed run and again every 9 hours until a run completes.
- **SC-007**: No Published Story has the same link, repo or model as another active Story.
- **SC-007a**: On at least 100 freshly labelled Stories at or above the check bar, at least 30 of them off-topic and none used to tune the check, it rejects at least 85% of off-topic Stories and wrongly rejects no more than 10% of on-topic ones. The minimum bar stays at 99 until this passes. (Was 90% and 5% until 2026-12-27.) During the first launch month, fewer than 1 in 20 spot-checked Published Stories are off-topic.
- **SC-007b** (replaces SC-007a): Before Lexer goes live, it runs in private for at least 7 days.
  - Claude and a model from another company each review every selected Story, without seeing Haiku's score or each other's answer. Both call at least 80% of the Finds something a developer could use or learn from, and at least 80% of the Big news important to developers. The two are measured apart, and "unsure" counts as no.
  - The Admin is shown one real day's list as readers would see it, and says yes. No labelling is asked.
  - Nothing is Published until this, SC-007c and SC-008a pass.
- **SC-007c**: On at least 50 real and 50 fake or harmful GitHub repos, none of them used to choose the limits, the Safety check stops at least 95% of the fake ones and at most 15% of the real ones. Claude sorts them by looking at each repo on GitHub, without downloading or running anything, before seeing the result. During the first launch month, no fake or harmful repo is Published.
- **SC-008**: Lexer's Published Stories contain no copied article text (spot check of 20 Stories per release).
- **SC-008a**: Claude reads every Private summary of the private week next to its Items; the other company's model reads the summary alone and judges whether it is clear and neutral. None contains copied article text or a serious factual error (wrong product, company or claim), and at least 90% are correct, neutral and in the right Topic. They also read 10 fallback summaries, with the same rule, and 10 links-only Headlines, none of them misleading, empty or from an X post. At least 90% of summary requests end in a valid summary.
- **SC-009**: Over any 7-day window, an average of 10–25 Stories are Published per day, excluding Pinned Stories.

## Assumptions

- Admin actions Pin, Hide and Merge are performed through Feature 2's admin page; this feature only honours their state.
- The private Admin alert destination is the existing private `#lexer-alerts` Discord channel; it is not a Channel in the glossary sense.
- "Activity" means each Source's engagement measure: HN points and comments, HF likes (and paper upvotes), X likes and reposts, GitHub stars.
- A Source's normal level is taken from roughly its last 14 days of history; a per-Source default is used until that history exists.
- The fallback summarizer is the free fallback model named in the constitution. In links-only mode the Headline is the clearest Item title, cleaned of clickbait markers, until a summary replaces it (see the Headline definition in `GLOSSARY.md`).
- 30 Private summaries should cost about $0.02 from the $3 Haiku cap, and less than $0.20 if every Story needs two calls at the highest estimated price. The fallback trial fits in the free daily allowance.
- At about 3 new passing verdicts a run, plus those already stored, 30 Private summaries are written within a day or two.
- Checking every new Story costs about $0.90 a month at 250 Stories a day and about $0.0001 each, and summaries about $0.50. Both fit in the $3 cap. When the cap is reached, the free check can't tell Finds from the rest, so no new Story is Published until the next month, except Pinned ones.
- The first test was small (40 Stories, 16 of them Unsure), so its numbers set a direction, not a target. The minimum score of 55 and the limits per Source are judgement. They are settings, and the private week may change them.
- For SC-007b, another company's model receives only what readers would see: Lexer's Headline, its summary and the public link.
- The Safety check lowers the risk of harmful links; it is not a malware scan. Hugging Face models are judged by Haiku's flag only.
- New Sources for Finds, learning from what the Admin saves, and following single readers are out of scope. Reader tracking stays forbidden (Constitution VII).
- Private summaries are never shown to readers. The Admin reads them in a list prepared for the review; a page for them is out of scope.
- Going live comes after SC-007b, SC-007c and SC-008a pass. Each production change needs the Admin's yes.
- The watchdog (FR-035a) runs in the same Worker as the pipeline. It catches crashed, stuck or skipped runs. A broken deploy or a removed Worker is covered when the optional `HEARTBEAT_URL` monitor is configured (FR-041); without that secret the gap remains (research R11).
- X developer terms require honouring deletions of posts Lexer stores. FR-007b's clearing rule, plus deleting within 24 hours of a request from X or the post's author, is the v1 answer. It was checked against the current terms on 2026-10-27, and the remaining gap is an accepted risk (research R13).
- Pinned Stories still follow the 7-day lifetime rule for Bumps; Pin only affects ordering and Published state.
- Similarity matching compares an Item against Stories with Items from the last 72 hours; exact link/repo/model matching applies to any active (not closed) Story.
- Items, Stories and Star snapshots are kept indefinitely at v1 volumes (a few hundred new Items per run); pruning can be added later.
- One Haiku check costs well under $0.001 (316 cost about $0.02 on 2026-12-25), and 20–30 Stories a day reach a bar of 1, so the check should cost less than $0.10 a month. The free check reuses the meaning comparison already done for grouping.
- The labels used for the 2026-12-25 comparison have all been seen while writing the check's wording. They may be used to tune it, but not to claim SC-007a.
- Hacker News, X or GitHub usually pick up real lab releases within 1–2 runs. Missing a lab announcement that no other Source picks up is accepted at launch.
- The labelled calibration set (100+ Items) serves SC-003. SC-007a needs its own fresh labels.
- The initial minimum bar is calibrated during planning against recorded Source data to hit the 10–25 per day target (SC-009).
- Out of scope: the website, Digests, Channels, Admin UI, search, Reddit and Product Hunt (ADR-0005).
