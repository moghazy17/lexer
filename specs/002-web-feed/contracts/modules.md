# Contract: modules

## `packages/shared`

```ts
isStoryId(value: string): boolean  // 's_' and a 26-character ULID; the builders throw on anything else
storyPath(id: string): string      // '/stories/s_…'
storyUrl(id: string): string       // 'https://lexer.news/stories/s_…'
```

## Pure modules (`apps/web/src/domain`, `src/feeds`)

```ts
// feedPath.ts: the only code that builds or reads list addresses
type FeedView = { tab: 'hot' | 'latest'; topic?: Topic; page: number };
TOPICS: readonly Topic[];                        // display order
feedPath(view: FeedView): string;
parsePage(value: string): number | undefined;     // '2' yes; '0', '02', 'x' no
parseTopic(value: string): Topic | undefined;
parseDay(value: string): { start: number; end: number } | undefined;   // UTC

// itemLabel.ts
itemLink(item: StoryItem): { label: string; sourceName: string; href?: string; discussionHref?: string };

// bumpTimeline.ts: Bumps grouped by UTC day, newest first
bumpTimeline(bumps: readonly Bump[]): readonly BumpDay[];

// mergeRules.ts: explains a refusal; the database transaction enforces it
type MergeRefusal = 'same_story' | 'not_active' | 'hidden' | 'already_merged'
  | 'survivor_not_published' | 'run_in_progress';
checkMerge(closing: MergeSide, survivor: MergeSide, runInProgress: boolean): MergeRefusal | undefined;

// feeds
renderRss(stories: readonly FeedStory[]): string;
renderJsonFeed(stories: readonly FeedStory[]): string;
renderSitemap(entries: readonly SitemapEntry[]): string;
```

## Store (`apps/web/src/store`)

`applyAction` can also refuse with `not_found`, `not_active_or_published`, `id_reused`, `state_changed`, `survivor_may_close_before_merge` and `merge_time_out_of_order`.

```ts
// readerStories.ts: returns only Stories readers may see
listFeed(db, view: FeedView): Promise<{ stories: ListedStory[]; hasNext: boolean }>;
findStoryPage(db, id): Promise<{ kind: 'story'; story: StoryPage } | { kind: 'moved'; id: string } | { kind: 'missing' }>;
listArchiveDays(db): Promise<ArchiveDay[]>;
listArchiveDay(db, day, topic?): Promise<ListedStory[]>;
listRecent(db, limit): Promise<FeedStory[]>;

// adminActions.ts: each call is one transaction with its log entry
applyAction(db, action: AdminAction, now: number): Promise<{ ok: true } | { ok: false; reason: string }>;
```

## Admin identity (`apps/web/src/admin/access.ts`)

```ts
verifyAdmin(request: Request, settings: AccessSettings): Promise<boolean>;   // false on any doubt
```
