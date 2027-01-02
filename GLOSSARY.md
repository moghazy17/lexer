# Lexer

Lexer (lexer.news) is a public site that collects trending news about AI, dev tools, open source and security, so tech readers can follow what's trending without social media.

## Content

**Source**:
A place Lexer pulls content from, such as Hacker News, GitHub Trending or a lab's blog.
_Avoid_: Feed, provider, origin

**Item**:
One raw post or link fetched from a Source. An Item not grouped into a Story within the 72h match window is skipped: it never becomes a Story, so stale news can't resurface as new.
_Avoid_: Article, post, entry, news

**Story**:
A group of Items about one real-world event or thing, such as a model release or a trending repo. It is the unit readers see. A Story that keeps trending is bumped instead of being created again.
_Avoid_: Article, post, news, cluster

**Hot score**:
How strongly a Story is trending right now. It combines how fast it is rising compared with its Sources' normal level, how many Sources mention it, and how recent it is.
_Avoid_: Rank, popularity, trend score

**Star snapshot**:
A GitHub repo's star count saved at one ingest run. The change between a repo's snapshots is its velocity, which feeds its Hot score.
_Avoid_: Star history, star count (when meaning the saved reading)

**Find**:
A Story about something a developer can use or learn a skill from, such as a tool, an agent skill, a workflow, a model they can run or a hands-on article. Finds are what Lexer is mainly for.
_Avoid_: Resource, tip, recommendation

**Big news**:
A Story about an event a developer can't use but needs to know, such as a major model launch or a serious security hole. Only the biggest are Published, below the Finds.
_Avoid_: Breaking news, Industry (that is a Topic)

**Relevance check**:
The test a Story must pass before it can be Published: is it a Find or Big news for developers? Opinion, gossip, drama and everything else fail. A Story that fails is kept and keeps absorbing Items, but is not Published unless it is Pinned.
_Avoid_: Filter, moderation, spam check

**Verdict**:
The stored result of a Story's Relevance check: whether Haiku calls it a Find, Big news or neither, its score, and whether it passes. It is reused until something new joins a rejected Story.
_Avoid_: Judgement, rating

**Safety check**:
The test that keeps fake or harmful repos off Lexer, such as copies of paid software, game cheats and repos that pose as a known project. A Story that fails it is never Published, not even when it is Pinned. If its repo fails later, Lexer hides the Story and tells the Admin.
_Avoid_: Spam check, malware scan

**Check bar**:
The Hot score from which a Story gets a Relevance check. It is never above the minimum bar for being Published.
_Avoid_: Threshold (without saying which)

**Free check**:
The older test of what a Story is about, which compares its meaning with reference examples and costs nothing. It stands in for Haiku when the budget cap is reached or Haiku won't judge a Story.
_Avoid_: Fallback check, embedding check

**Hot**:
Describes a Story whose Hot score is high enough to get a badge in the feed. A Hot Story is not sent to Channels by itself; only a Digest or a Big Story alert is.
_Avoid_: Trending, viral, top

**Hot level**:
The Hot score at which a Story counts as Hot. It is a setting of its own, separate from the bar for being Published.
_Avoid_: Hot bar, badge threshold

**Hot feed**:
The home page list of Published Stories that are trending now: Pinned ones first, then by Hot score.
_Avoid_: Front page, timeline

**Published**:
Describes a Story that is summarized and shown to readers. A Find is Published when it passes its checks and is among the best of the day; Big news must also cross the minimum bar. While Lexer is not live, such Stories are selected but not Published.
_Avoid_: Live, visible, approved

**Headline**:
The neutral, non-clickbait title Lexer writes for a Story, separate from the titles of its Items. When no summarizer is available (links-only mode), the Headline is the clearest Item title, cleaned of clickbait markers, until a written Headline replaces it. The text of an X post is never used as a Headline.
_Avoid_: Title (when meaning the Story's own)

**Private summary**:
A Headline and summary written for a Story that is not Published, so the Admin can judge the writing before readers see any. It does not Publish the Story.
_Avoid_: Draft, preview, test summary

**Bump**:
A Story getting new Items or new activity, which refreshes its Hot score. A Story can be Bumped until it has had 7 days with no activity. After that, the same thing trending again starts a new Story that links back to the old one.
_Avoid_: Update, refresh, repost

**Story page**:
Lexer's own page for one Story, showing its summary, Topic, every Item's link and its Bump timeline.
_Avoid_: Article page, detail view

**Topic**:
One of a fixed set of categories a Story belongs to: Models, Tools, Repos, Security, Industry.
_Avoid_: Tag, category, section

**Archive**:
Every Story ever published, browsable by date and Topic.
_Avoid_: History, backlog

## Editorial

**Admin**:
The site operator, who can pin, hide or merge Stories. There is no review step before publishing.
_Avoid_: Moderator, editor

**Pin**:
An Admin action that keeps a Story at the top regardless of its Hot score.

**Merge**:
An Admin action that joins two Stories about the same event into one.

**Watchlist**:
The curated set of X accounts Lexer reads from.
_Avoid_: Follow list, tracked accounts

## Delivery

**Channel**:
A way Stories reach readers outside the website: email, Discord or Telegram.
_Avoid_: Platform, integration, medium

**Subscription**:
A reader's request to receive email Digests. It needs no account. Discord and Telegram readers join Lexer's own server or channels instead.
_Avoid_: Account, signup, membership

**Cadence**:
How often a Digest goes out: daily by default, weekly as an option.
_Avoid_: Frequency, schedule

**Digest**:
A curated set of Stories sent to a Subscription, or posted to Lexer's own Discord and Telegram, at a Cadence.
_Avoid_: Newsletter, roundup, summary

**Big Story alert**:
A single Story posted to Lexer's own Discord and Telegram as soon as its Hot score passes a much higher bar than Published. At most 3 a day. Not the same as an Admin alert, which reports a pipeline problem.
_Avoid_: Breaking news, push, notification
