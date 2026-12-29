# Feature Specification: Web feed

**Feature Branch**: `002-web-feed`
**Created**: 2026-12-27
**Status**: Draft, awaiting Admin approval
**Input**: The Feature 2 prompt in `docs/PLAYBOOK.md`, Phase B

Terms follow `GLOSSARY.md`. Feature 1 (`specs/001-pipeline-core/`) produces the Stories this feature shows.

## Clarifications

### Session 2026-12-27

- Q: Who can open the site before the public launch? → A: Only people the Admin invites. The Admin lifts this at launch.
- Q: Can a Merge be undone? → A: No. The Admin confirms first, and a log records what moved so a mistake can be repaired by hand.
- Q: Where do Pinned Stories stay on top? → A: In the Hot feed only. Every other list stays in date order. This narrows Feature 1's FR-016.
- Q: What does the feed look like? → A: A compact list: Headline, 2-sentence summary, one line of details. No images. Light and dark follow the reader's system.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - See what is hot (Priority: P1)

A tech reader opens the home page and sees the Published Stories that are trending now, strongest first, and narrows them to a Topic.

**Why this priority**: This is the product. Everything else supports it.

**Independent Test**: Seed Published Stories, open the home page, and check order, badges, Topic chips and paging.

**Acceptance Scenarios**:

1. **Given** Published Stories with different Hot scores, **When** the reader opens the home page, **Then** Pinned Stories come first and the rest follow by Hot score, highest first.
2. **Given** a Story whose Hot score reaches the Hot level, **When** it is listed, **Then** it carries a Hot badge; a Story below that level doesn't.
3. **Given** the Hot feed, **When** the reader picks the Security chip, **Then** only Security Stories are listed, and the filtered view has its own link that can be shared.
4. **Given** the Hot feed, **When** the reader opens the Latest tab, **Then** Stories are ordered by when they were Published, newest first, and a chosen Topic stays chosen.
5. **Given** more Stories than fit on a page, **When** the reader presses "Load more", **Then** the next Stories are added below, with none shown twice.
6. **Given** a browser without scripts or a crawler, **When** it follows "Load more", **Then** it reaches the next page at its own `/page/N` address with the same Stories.
7. **Given** no Published Stories, **When** the reader opens the home page, **Then** a short message says there are none yet.

---

### User Story 2 - Read one Story (Priority: P1)

A reader opens a Story page from the feed or a shared link, to understand what happened and reach the original links.

**Why this priority**: Digests and Channels will link here. The address must work for good.

**Independent Test**: Open a seeded Story's address and check every part of the page.

**Acceptance Scenarios**:

1. **Given** a Published Story, **When** the reader opens its Story page, **Then** they see its Headline, summary, Topic, every Item's link with its Source, and the Bump timeline.
2. **Given** a Story that replaced an older Published one, **When** its page opens, **Then** a "Previously" link leads to the older Story.
3. **Given** a Story's Headline is rewritten, **When** a reader opens a link shared earlier, **Then** it still leads to that Story.
4. **Given** a Story that was Merged into another, **When** a reader opens its old link, **Then** they land on the surviving Story's page.
5. **Given** a Story that is hidden or not Published, **When** someone opens its address, **Then** they get "not found" and learn nothing about the Story.
6. **Given** a Story without a written summary yet, **When** its page opens, **Then** the Headline and Item links are shown, without an empty space or an error.

---

### User Story 3 - Correct the feed (Priority: P2)

The Admin opens the admin page, finds a Story and Pins, Hides or Merges it.

**Why this priority**: There is no review before Publishing, so the Admin needs a way to fix mistakes before the public launch.

**Independent Test**: With seeded Stories, do each action, then check the reader pages and what Feature 1's next run does.

**Acceptance Scenarios**:

1. **Given** anyone who is not the Admin, **When** they open the admin page or send an admin action directly, **Then** it is refused, and nothing changes.
2. **Given** a Published Story, **When** the Admin Pins it, **Then** it leads the Hot feed until it is unpinned.
3. **Given** a Published Story, **When** the Admin Hides it, **Then** it leaves every reader page and feed within 1 minute; **When** the Admin unhides it, **Then** it returns.
4. **Given** an active Story that isn't Published, **When** the Admin Pins it, **Then** the page says it will appear after the next run, and it does.
5. **Given** two active Stories about one event, **When** the Admin picks the survivor and confirms, **Then** all Items and Bumps belong to the survivor, the other Story is closed, and later matching Items join the survivor.
6. **Given** a pipeline run is in progress, **When** the Admin tries to Merge, **Then** the Merge is refused with a message to try again in a few minutes, and nothing changes.

---

### User Story 4 - Browse the Archive (Priority: P2)

A reader looks up what was Published on a past day, optionally for one Topic.

**Why this priority**: It keeps old Stories reachable for readers and crawlers once they leave the Hot feed.

**Independent Test**: Seed Stories over several days and Topics, then browse by day and Topic.

**Acceptance Scenarios**:

1. **Given** Stories Published on several days, **When** the reader opens the Archive, **Then** they can pick any day that has Stories, newest day first.
2. **Given** an Archive day, **When** it opens, **Then** it lists every Story Published that day (UTC), closed ones included, newest first.
3. **Given** an Archive day, **When** the reader picks a Topic, **Then** only that Topic's Stories remain.
4. **Given** an impossible or empty day, **When** it is opened, **Then** the reader gets "not found".

---

### User Story 5 - Follow Lexer from a feed reader (Priority: P3)

A reader subscribes to the RSS feed or JSON feed; search engines find Stories through the sitemap.

**Why this priority**: Tech readers use feed readers, and it needs no reader data.

**Independent Test**: Validate both feeds, the sitemap and robots.txt against their formats with seeded Stories.

**Acceptance Scenarios**:

1. **Given** Published Stories, **When** a feed reader loads either feed, **Then** it gets the 50 most recently Published, each with Headline, summary, Topic, Published time and Story page link.
2. **Given** a Story's Headline or summary changes, **When** the feed is read again, **Then** the Story is still the same entry, not a new one.
3. **Given** Published Stories, **When** a crawler reads the sitemap, **Then** it finds every Story page and Archive day, and no hidden, Merged or unpublished Story.

---

### User Story 6 - Know who runs this (Priority: P3)

A reader, or a site owner who saw Lexer's fetches, learns what Lexer is, how it works, what it stores and how to reach the Admin.

**Why this priority**: Lexer's User-Agent already links to `/about`.

**Independent Test**: Open both pages from any page's footer.

**Acceptance Scenarios**:

1. **Given** any reader page, **When** the reader follows the footer links, **Then** they reach the about and privacy pages.
2. **Given** a site owner, **When** they open `/about`, **Then** they learn what Lexer fetches, how often, and how to ask for a removal.
3. **Given** the privacy page, **When** it is read, **Then** its claims match what the site does: no accounts, no cookies set for readers, anonymous visit counts only.

### Edge Cases

- **Published without a Headline**: the Story isn't shown anywhere until it has one.
- **Story moves between pages while the reader loads more**: it is never shown twice. A Story that moved up may be missed until the page is reloaded.
- **Page number out of range or malformed**: "not found". `/page/1` leads to the first page's normal address.
- **Item removed at its Source**: its link isn't listed. A Story whose Items were all removed stays readable without links.
- **Item from X**: shown as "Post by @handle on X" with a link, never with the post's text.
- **Item with an unsafe link** (not http or https): shown without a link.
- **Previous Story hidden or never Published**: no "Previously" link. If it was Merged, the link leads to its survivor.
- **Pinned Story closes**: it stays on top of the Hot feed until unpinned.
- **Story both Pinned and hidden**: Hide wins.
- **Merge refused**: when both picks are the same Story, when either is closed, hidden or already Merged, or when only one is Published and it isn't the survivor. Also when both have been quiet for over 7 days, because they close at the next run, and when an earlier Merge into either has a later time.
- **Two Admin actions at once, or one sent twice**: the result is the same as doing it once.
- **Stored data can't be read**: the reader gets a short error page, never internal details, and it isn't kept for later visitors.
- **Text from Sources containing markup**: always shown as plain text.

## Requirements *(mandatory)*

### Functional Requirements

**What readers can see**

- **FR-001**: Reader pages and feeds MUST show only Stories that are Published, not hidden, not Merged and have a Headline.
- **FR-002**: Reader pages MUST be complete without scripts, readable by crawlers, in English, and usable on a phone.
- **FR-003**: Lexer MUST NOT show copied article text: no Item excerpts, and no text of X posts as an Item's label. The private admin page may show it, so the Admin can tell duplicates apart.
- **FR-004**: Every time shown or used to group by day MUST be UTC and labelled so.
- **FR-005**: A new pipeline run's results MUST be visible within 5 minutes. A hidden Story MUST be gone within 1 minute.

**Feed**

- **FR-006**: The Hot feed MUST list active Stories plus Pinned ones: Pinned first, then by Hot score. Closed Stories otherwise leave it.
- **FR-007**: A Story MUST get the Hot badge when it is active and its Hot score reaches a Hot level that the Admin can change without a code change. The Hot level is separate from the Published bar.
- **FR-008**: The Latest tab MUST list all Stories by Published time, newest first. Pin has no effect there.
- **FR-009**: Topic chips (Models, Tools, Repos, Security, Industry) MUST filter both tabs. Each combination of tab, Topic and page MUST have its own address.
- **FR-010**: A page MUST hold 30 Stories. "Load more" MUST be a normal link to the next page that adds Stories in place when scripts run. On the last page it MUST be absent.
- **FR-011**: Each listed Story MUST show its Headline (linking to its Story page), summary if any, Topic, number of distinct Sources, and last-activity time in Hot or Published time in Latest.

**Story page**

- **FR-012**: Each Published Story MUST have one permanent address that doesn't depend on its Headline staying the same. Its format MUST be fixed in the plan, because later features send it to Discord, Telegram and email.
- **FR-013**: The Story page MUST show the Headline, summary, Topic, Hot badge if earned, Published time, every Item's link with its Source name, and the Bump timeline.
- **FR-014**: An Item MUST be labelled with its title at the Source, except X Items ("Post by @handle on X").
- **FR-015**: A Story that replaced an older one MUST link to it as "Previously" when readers can see the older one.
- **FR-016**: A Merged Story's address MUST lead permanently to the final survivor, after several Merges too.
- **FR-017**: Shared links MUST show the Headline and summary in link previews.

**Archive**

- **FR-018**: The Archive MUST list every day with visible Stories and, for each day, all its Stories, filterable by Topic. Each day and Topic MUST have its own address.

**Feeds and crawlers**

- **FR-019**: The RSS feed and JSON feed MUST carry the 50 most recently Published Stories, with an identity that never changes for a Story, and be discoverable from every page.
- **FR-020**: The sitemap MUST list every visible Story page, every Archive day and the fixed pages. It MUST keep working past 50,000 addresses.
- **FR-021**: robots.txt MUST allow reader pages, exclude the admin page and name the sitemap.

**About and privacy**

- **FR-022**: `/about` MUST say what Lexer is, how Stories are chosen, that summaries are written by AI, what its fetcher does, and how to contact the Admin and ask for a removal.
- **FR-023**: The privacy page MUST say what is and isn't collected, including the hosting provider's short-lived request logs. The site MUST NOT set cookies for readers or load anything from third parties, except Cloudflare Web Analytics. The pre-launch sign-in cookie is the one exception, and ends at launch.

**Admin**

- **FR-024**: The admin page and every admin action MUST be refused to anyone but the Admin. The site MUST verify the Admin's identity itself on each request, so a mistake in the outer sign-in setup doesn't open it. An Admin sign-in lasts at most 24 hours.
- **FR-025**: An admin action MUST be accepted only from the admin page itself, so another website can't trigger it through the Admin's browser.
- **FR-026**: The admin page MUST list Stories, including those not Published, with Headline or first Item title, state, Hot score, relevance, and Pinned and hidden marks. The Admin MUST be able to narrow them by state and by words in the Headline or Item titles. The word search covers active and Published Stories.
- **FR-027**: The Admin MUST be able to Pin and unpin, and Hide and unhide. Pin is offered for active or Published Stories only.
- **FR-028**: Pinning a Story that isn't Published MUST leave Publishing to Feature 1's next run.
- **FR-029**: The Admin MUST be able to Merge two active Stories: choose the survivor, see both side by side, then confirm.
- **FR-030**: A Merge MUST apply fully or not at all. It moves all Items, Bumps and matching identities to the survivor, closes the other Story and points it to the survivor. The survivor keeps its own Headline and summary until Feature 1's rules rewrite them.
- **FR-031**: A Merge MUST NOT happen while a pipeline run is in progress, and MUST NOT make any later run fail.
- **FR-032**: Each admin action MUST be logged with its time, action and Stories. A Merge's entry MUST also list the Items moved.

**Before launch**

- **FR-033**: Until the Admin launches the site, only invited people MUST be able to open any page. Launching MUST NOT need a code change. The invited people's email addresses MUST be removed from the sign-in setup at launch.
- **FR-034**: Search engines MUST NOT index the site before launch.

**Monitoring**

- **FR-036**: From launch on, an outside check MUST tell the Admin when the home page stops answering.

**Testing**

- **FR-035**: Feed and filter, Load more, the Story page, the Archive, and admin Pin, Hide, Merge and refusal MUST each have an automated reader-flow test that runs on every PR (Constitution III).

### Key Entities

- **Story, Item, Bump timeline**: created by Feature 1. This feature reads them and changes only the Pinned, hidden and Merged state, and what a Merge moves.
- **Hot level**: the Hot score at which a Story gets the Hot badge.
- **Admin action log**: one entry for each Pin, unpin, Hide, unhide or Merge, with its time, the Stories, and the Items a Merge moved.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a mid-range phone over 4G, the home page's main content appears within 2.5 seconds for at least 75% of visits.
- **SC-002**: A reader reaches an original link from the home page in at most 2 clicks.
- **SC-003**: Every Story address ever shared keeps leading to its Story or its survivor, unless the Story is hidden.
- **SC-004**: No hidden, unpublished or Merged Story appears on any reader page, feed or sitemap in the automated tests.
- **SC-005**: The Admin can Pin or Hide a Published Story in under 30 seconds, and Merge two in under 2 minutes.
- **SC-006**: Every attempt to reach the admin page or its actions without the Admin's identity is refused.
- **SC-007**: Pages have no automated accessibility violations at WCAG 2.2 AA, in light and dark.
- **SC-008**: Both feeds pass a standard validator.
- **SC-009**: The site adds no fixed monthly cost.
- **SC-010**: In the one-week private test, at least 7 of about 10 readers find a Story useful, and the Admin reviews all problems reported before launch.

## Assumptions

- Nothing is Published yet, so building and testing use local seeded Stories. Proving the feature on real Stories (playbook step 11) waits for Feature 1's step A10.
- The Hot level's final value is chosen with `publish.bar` in step A10. Until then a provisional value is used.
- There is one Admin. The log needs no name.
- A recurrence starts a new Story by design, so closed Stories are linked by "Previously" and can't be Merged.
- Feature 1 already honours Pinned, hidden and Merged state. No change to the pipeline's code is expected; if one is needed, the Admin is asked first.
- The contact address on `/about` is `hello@lexer.news`. The Admin creates that mailbox before launch.
- The pipeline track changes Feature 1's links-only Headlines so they never use the text of an X post. It must land before anything is Published.
- Out of scope: reader search, email, Channels, WebMCP, accounts, comments, per-Topic feeds, images, and undoing a Merge.
