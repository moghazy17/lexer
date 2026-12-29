import type { SummaryMode, Topic } from '@lexer/shared';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Runs start every 3 hours on the hour (UTC). Each starts, writes its match results and ends at these offsets into its slot. */
const RUN_MS = 3 * HOUR;
const RUN_START_MS = 30_000;
const RUN_NOW_MS = 120_000;
const RUN_END_MS = 180_000;
/** The first run that finds a Story inactive for 7 days closes it. */
const CLOSE_AFTER_SLOTS = (7 * DAY) / RUN_MS;
const RUN_WINDOW_SLOTS = (16 * DAY) / RUN_MS;
const BULK_COUNT = 70;
const CLOSED_COUNT = 14;
const MARKUP = '<script>alert(1)</script> & "quotes"';

type Kind = 'hn' | 'hf_models' | 'hf_papers' | 'rss' | 'x' | 'github';

export interface SourceRow {
  id: string;
  kind: Kind;
  name: string;
  publisher: string | null;
  url: string | null;
  enabled: 0 | 1;
}

export interface ItemRow {
  id: string;
  source_id: string;
  source_key: string;
  url: string | null;
  canonical_url: string | null;
  repo: string | null;
  hf_model: string | null;
  title: string;
  excerpt: string | null;
  author: string | null;
  published_at: number | null;
  first_seen_at: number;
  backfill: 0 | 1;
  story_id: string;
  embed_attempts: number;
  removed_at: number | null;
  text_cleared_at: number | null;
  tracked_only: 0 | 1;
}

export interface StoryRow {
  id: string;
  state: 'active' | 'closed';
  created_at: number;
  anchor_item_id: string;
  previous_story_id: string | null;
  last_activity_at: number;
  closed_at: number | null;
  hot_score: number;
  hot_breakdown: string;
  relevant: 0 | 1;
  relevance_score: number;
  verdict_score: number | null;
  published_at: number | null;
  pinned: 0 | 1;
  hidden: 0 | 1;
  merged_into: string | null;
  headline: string | null;
  summary: string | null;
  topic: Topic | null;
  key_names: string | null;
  summary_mode: SummaryMode;
  summary_sources: string;
  summarized_at: number | null;
  summary_failures: number;
}

export interface StoryKeyRow { kind: 'url' | 'repo' | 'model'; key: string; story_id: string }
export interface BumpRow { story_id: string; run_id: string; at: number; reason: 'new_item' | 'activity'; sources: string }
export interface RunRow {
  id: string;
  scheduled_for: number;
  started_at: number;
  finished_at: number;
  status: 'completed';
  lease_until: 0;
  stage: 'alerted';
  config_version: string;
  stats: string;
}

/**
 * Rows of the local sample, relative to `now` and the same for the same `now`.
 * Insert `items` before `stories` without `story_id`, then apply `items.story_id`:
 * it and `stories.anchor_item_id` reference each other.
 */
export interface SampleData {
  sources: readonly SourceRow[];
  runs: readonly RunRow[];
  items: readonly ItemRow[];
  stories: readonly StoryRow[];
  story_keys: readonly StoryKeyRow[];
  bumps: readonly BumpRow[];
}

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function base32(value: number, width: number): string {
  let digits = '';
  for (let place = 0; place < width; place += 1) {
    digits = ALPHABET[value % 32]! + digits;
    value = Math.floor(value / 32);
  }
  return digits;
}

/** A Story id as stored: `s_` and 26 ULID characters, so none may be I, L, O or U. */
const storyId = (n: number): string => `s_01DEM0${base32(n, 20)}`;
const itemId = (n: number): string => `01K6DEM000${base32(n, 16)}`;

/** What the Playwright tests and `npm run dev` look for. */
export const SAMPLE = {
  /** Active, Pinned, Hot score 0.3. */
  pinnedStoryId: storyId(1),
  /** Pinned and closed, Hot score 0.5, so it stays at the top of the Hot feed. */
  closedPinnedStoryId: storyId(2),
  /** Published and hidden with Hot score 3.9; also the survivor of a Merge and the hidden previous Story. */
  hiddenStoryId: storyId(3),
  /** Pinned and hidden: Hide wins. */
  hiddenPinnedStoryId: storyId(4),
  /** Merged into `hiddenStoryId`, so its address answers not found. */
  mergedIntoHiddenStoryId: storyId(5),
  /** Merged into `mergeChainMiddleId`, which is Merged into `mergeSurvivorId`. */
  mergedStoryId: storyId(6),
  mergeChainMiddleId: storyId(7),
  mergeSurvivorId: storyId(8),
  /** Its previous Story is `hiddenStoryId`, so its page has no "Previously" link. */
  previousHiddenStoryId: storyId(9),
  /** Its "Previously" link leads to `previousClosedStoryId`. */
  previousStoryId: storyId(10),
  previousClosedStoryId: storyId(11),
  /** Its "Previously" link leads to `mergeSurvivorId`, through `mergedStoryId`. */
  previousMergedStoryId: storyId(12),
  /** Published, not yet summarized. */
  noHeadlineStoryId: storyId(13),
  /** Active, not Published: it failed the Relevance check despite Hot score 3.6. */
  unpublishedHotStoryId: storyId(14),
  /** Active, not Published: Hot score 0.2 is below the bar. */
  unpublishedLowStoryId: storyId(15),
  /** Links-only: summary NULL. Its Hacker News Item has no url. */
  linksOnlyStoryId: storyId(16),
  /** Items of every Source kind. */
  allSourcesStoryId: storyId(17),
  /** Its GitHub Item is tracking-only. */
  trackedRepoStoryId: storyId(18),
  /** Two rss Items from one publisher, which count as one Source. */
  samePublisherStoryId: storyId(19),
  /** Headline and an Item title hold markup; one Item's url is `javascript:alert(1)`. */
  htmlStoryId: storyId(20),
  /** 40 Bumps over 5 days, and a removed Item. */
  manyBumpsStoryId: storyId(21),
  /** Two active Published Stories about one event, ready for a Merge. */
  mergeCandidates: [storyId(22), storyId(23)] as const,
  /** The title of every X Item. */
  xTitle: 'ZZXTEXTZZ This sentence is the text of an X post and must never appear on the site.',
  /** Every Item excerpt. */
  excerpt: 'ZZEXCERPTZZ This sentence is an Item excerpt and must never appear on the site.',
};

const SOURCES: readonly SourceRow[] = [
  { id: 'hn', kind: 'hn', name: 'Hacker News', publisher: null, url: null, enabled: 1 },
  { id: 'hf-models', kind: 'hf_models', name: 'Hugging Face Models', publisher: null, url: null, enabled: 1 },
  { id: 'hf-papers', kind: 'hf_papers', name: 'Hugging Face Daily Papers', publisher: null, url: null, enabled: 1 },
  { id: 'x', kind: 'x', name: 'X Watchlist', publisher: null, url: null, enabled: 1 },
  { id: 'github', kind: 'github', name: 'GitHub', publisher: null, url: null, enabled: 1 },
  { id: 'rss:openai', kind: 'rss', name: 'OpenAI News', publisher: 'OpenAI', url: 'https://openai.com/news/rss.xml', enabled: 1 },
  { id: 'rss:deepmind', kind: 'rss', name: 'Google DeepMind', publisher: 'Google', url: 'https://deepmind.google/blog/rss.xml', enabled: 1 },
  { id: 'rss:huggingface', kind: 'rss', name: 'Hugging Face Blog', publisher: 'Hugging Face', url: 'https://huggingface.co/blog/feed.xml', enabled: 1 },
  { id: 'rss:github', kind: 'rss', name: 'GitHub Blog', publisher: 'GitHub', url: 'https://github.blog/feed/', enabled: 1 },
  { id: 'rss:cloudflare', kind: 'rss', name: 'Cloudflare Blog', publisher: 'Cloudflare', url: 'https://blog.cloudflare.com/rss/', enabled: 1 },
  { id: 'rss:meta-ai', kind: 'rss', name: 'Meta AI', publisher: 'Meta', url: 'https://ai.meta.com/blog/rss/', enabled: 0 },
  { id: 'rss:mistral', kind: 'rss', name: 'Mistral AI', publisher: 'Mistral', url: 'https://mistral.ai/news/rss.xml', enabled: 0 },
  { id: 'rss:github-changelog', kind: 'rss', name: 'GitHub Changelog', publisher: 'GitHub', url: 'https://github.blog/changelog/feed/', enabled: 1 },
];
const RSS_SITES: Record<string, string> = {
  'rss:github': 'https://github.blog/',
  'rss:github-changelog': 'https://github.blog/changelog/',
  'rss:huggingface': 'https://huggingface.co/blog/',
};

const COMPANIES = [
  'Fernhollow', 'Brindleton Labs', 'Marrowlight', 'Hollowbeam', 'Wrenfield Systems', 'Thistlebone',
  'Cinderquay', 'Palemont Research', 'Duskharbor', 'Elmwharf', 'Rooksley', 'Ostralean',
];
const PRODUCTS = [
  'Quillstack', 'Cobblewick', 'Pellworth', 'Greypine', 'Saltberry', 'Larkquay',
  'Mirefen', 'Ashcote', 'Pinehollow', 'Elmsworth', 'Saltmarsh', 'Thistledown',
];
const VERSIONS: Record<Topic, readonly string[]> = {
  Models: ['7B', '8B', '13B', 'Mini', 'Pro'],
  Tools: ['2', '3', '4', '5'],
  Repos: ['1.0', '2.0', '2.1', '3.0'],
  Security: ['2', '3', '4', '5'],
  Industry: ['2', '3', '4', '5'],
};
const WORDS: Record<string, readonly string[]> = {
  task: ['code completion', 'structured data extraction', 'long-document summarization', 'function calling', 'multilingual retrieval', 'log analysis', 'document question answering', 'tool use'],
  feature: ['incremental builds', 'parallel test runners', 'a built-in profiler', 'offline documentation', 'native arm64 builds', 'typed plugin APIs', 'a retry scheduler', 'built-in policy checks', 'structured log export', 'workspace caching', 'a faster package resolver', 'shell completions'],
  modelFeature: ['a longer context window', 'a structured output mode', 'a quantized variant', 'tool-calling support', 'an updated tokenizer', 'image input', 'batched inference', 'a distilled checkpoint'],
  license: ['an Apache 2.0 license', 'an MIT license', 'a BSD license'],
  platform: ['Windows', 'Linux', 'macOS', 'arm64 servers'],
  limitation: ['the old command-line flags', 'support for the previous config format', 'the same memory use'],
  thing: ['deterministic workflow engine', 'vector store written in Rust', 'terminal-based SQL client', 'parser generator for small languages', 'rate limiter for HTTP APIs', 'log tailer with structured filters', 'static-site testing tool', 'distributed task queue'],
  stars: ['5,000', '10,000', '20,000', '50,000'],
  vuln: ['a remote code execution flaw', 'a path traversal bug', 'a privilege escalation bug', 'an SQL injection', 'a deserialization flaw', 'an authentication bypass', 'a cross-site scripting bug'],
  component: ['the HTTP parser', 'the plugin loader', 'the authentication layer', 'the file upload handler', 'the query planner', 'the URL router', 'the dependency resolver'],
  note: ['says no public exploitation is known', 'credits an external report', 'lists the affected versions', 'says the issue was found internally'],
  extra: ['a technical report', 'a reference implementation', 'an evaluation harness', 'conversion scripts for other toolkits'],
  amount: ['12', '24', '40', '85'],
  goal: ['a larger training cluster', 'a documentation team', 'a security review of the codebase', 'a hosted offering', 'the next major release'],
  segment: ['small teams', 'self-hosted users', 'enterprise customers', 'students'],
  change: ['takes effect for new customers first', 'lowers the price of the entry plan', 'adds a usage-based option'],
};
const PAPERS = ['{p}: scaling {task} with sparse adapters', 'Efficient {task} with {p}', 'Evaluating {p} on {task}', 'A benchmark for {task}'];

/** Headline, Item title and two-sentence summary. */
type Template = readonly [headline: string, title: string, summary: string];
const TEMPLATES: Record<Topic, readonly Template[]> = {
  Models: [
    ['{c} releases {p} {v} weights under {license}', '{p} {v}: open weights for {task}', '{c} has published the weights of {p} {v}, a model built for {task}. The release includes a model card, evaluation code and {extra}.'],
    ['{c} open-sources {p} {v} for {task}', '{c} makes {p} {v} available for download', '{p} {v} is the newest open-weights model from {c}, aimed at {task}. The weights are available under {license} together with {extra}.'],
    ['{p} {v} model card details limits for {task}', 'Model card: {p} {v} from {c}', '{c} has published a model card for {p} {v} that describes its {task} results and known limits. The card says the numbers come from internal test sets and ships with {extra}.'],
    ['{c} reports {task} gains in {p} {v}', '{p} {v} evaluation notes', '{c} reports that {p} {v} performs better than its predecessor on {task}. The evaluation code is published so the results can be rerun.'],
    ['{c} adds {modelFeature} to {p} {v}', '{p} {v} now has {modelFeature}', '{c} has added {modelFeature} to {p} {v}, its model for {task}. The change is part of a release under {license}.'],
  ],
  Tools: [
    ['{c} ships {p} {v} with {feature}', '{p} {v} release notes', '{c} has released {p} {v}, which adds {feature}. The update is available now for {platform}.'],
    ['{p} {v} adds {feature}', 'What is new in {p} {v}', '{p} {v} is available with {feature}. {c} says the release keeps {limitation}.'],
    ['{c} ports {p} to {platform}', '{p} now runs on {platform}', '{c} has ported {p} to {platform} after requests from users. The port ships with {feature} and is described in the release notes.'],
    ['{c} publishes {p} {v} release candidate with {feature}', '{p} {v} release candidate', '{c} has published a release candidate for {p} {v} that includes {feature}. The team asks for reports from {platform} before the stable build.'],
  ],
  Repos: [
    ['{c} open-sources {repo}, a {thing}', '{repo}: a {thing}', '{c} has published {repo} as open source under {license}. The repository implements a {thing} and ships with {feature}.'],
    ['{repo} passes {stars} stars', '{repo} on GitHub', 'The repository {repo} has passed {stars} stars on GitHub. It implements a {thing} and is maintained by {c} under {license}.'],
    ['{repo} {v} adds {feature}', '{repo} {v} release', '{repo} {v} has been released with {feature}. The project is maintained by {c} and is available under {license}.'],
    ['Maintainers of {repo} publish a roadmap for a {thing}', 'Roadmap for {repo}', 'The maintainers of {repo} have published a roadmap that puts a {thing} next. {c}, which sponsors the project, says the plan covers the next three releases.'],
  ],
  Security: [
    ['{c} patches {vuln} in {p} {v}', 'Security advisory for {p} {v}', '{c} has released {p} {v} to fix {vuln} in {component}. The advisory advises upgrading and {note}.'],
    ['Researchers detail {vuln} in {p}', 'Write-up: {vuln} in {p}', 'Researchers have published a write-up on {vuln} in {p} that affects {component}. {c} has released a fix in {p} {v} and {note}.'],
    ['Maintainers of {repo} release a fix for {vuln}', '{repo}: fix for {vuln}', "The maintainers of {repo} have released a fix for {vuln} reported through the project's security contact. Users of version {v} and earlier are advised to upgrade."],
    ['{c} warns of {vuln} in {p} {v}', '{p} {v} security notice', '{c} has warned that {p} {v} and earlier are affected by {vuln} in {component}. A patched build is available, and the notice {note}.'],
  ],
  Industry: [
    ['{c} raises ${amount}M to build a {thing}', '{c} announces ${amount}M in funding', '{c} has raised ${amount}M to develop a {thing}. The company says the round will pay for {goal}.'],
    ['{c} acquires {other}', '{c} to acquire {other}', '{c} has agreed to acquire {other}, the company behind {p}. The team will join {c} to work on a {thing}.'],
    ['{c} changes {p} pricing for {segment}', 'New {p} pricing for {segment}', '{c} has changed the pricing of {p} for {segment}. The company says the change {change}.'],
    ['{c} and {other} partner on a {thing}', '{c} and {other} announce a partnership', '{c} and {other} have announced a partnership to build a {thing}. The first joint release is planned for later this year.'],
    ['{c} opens a second engineering office', '{c} expands with a second office', '{c} will open a second engineering office to grow the team working on a {thing}. The company says it expects to hire for {goal}.'],
    ['{c} announces ${amount}M funding round', '{c} closes ${amount}M in funding', '{c} has announced ${amount}M in funding for a {thing}. The company named {goal} as the first priority for the new funding.'],
  ],
};

/** Which Sources an Item of a Story in each Topic comes from. */
const POOLS: Record<Topic, readonly string[]> = {
  Models: ['hn', 'hf-models', 'x', 'rss:huggingface', 'hf-papers'],
  Tools: ['hn', 'x', 'rss:github', 'github'],
  Repos: ['hn', 'github', 'x', 'rss:github', 'rss:github-changelog'],
  Security: ['hn', 'x', 'github', 'rss:github'],
  Industry: ['hn', 'x', 'rss:github'],
};
/** Tools comes round more often so that it alone fills more than one page. */
const TOPIC_CYCLE: readonly Topic[] = ['Tools', 'Models', 'Tools', 'Security', 'Repos', 'Tools', 'Industry'];
/** Age in runs at most a week: a Story stays active for 7 days without activity. */
const AGE_SLOTS = [0, 1, 2, 5, 9, 10, 12, 17, 18, 20, 25, 26, 28, 33, 34, 36, 41, 42, 44, 49, 50, 52, 55];
const ITEM_COUNTS = [1, 2, 3, 4, 5, 3, 2, 1, 4];
/** Share of the Hot score per distinct Source, best first. */
const SHARE = [[1], [0.6, 0.4], [0.5, 0.3, 0.2], [0.4, 0.3, 0.2, 0.1], [0.35, 0.25, 0.2, 0.12, 0.08], [0.3, 0.2, 0.16, 0.14, 0.1, 0.1]];

function fill(text: string, slots: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (slot, name: string) => {
    const value = slots[name];
    if (value === undefined) throw new Error(`No sample text for ${slot}`);
    return value;
  });
}

interface StoryText {
  company: string;
  /** The company without spaces, as a GitHub owner or a model org spells it. */
  owner: string;
  product: string;
  slug: string;
  /** Up to 15 letters and digits, as X requires for a link to a post. */
  handle: string;
  version: string;
  headline: string;
  title: string;
  summary: string;
}

/**
 * The company and product a Story is about. Each `subject` below 144 is a different pair, so
 * two Stories with different subjects never share a repo, a model or a link.
 * `template` picks the Headline and summary: `subject` by default, or an explicit index for
 * Stories about one event that must not read the same.
 */
function storyText(topic: Topic, subject: number, template = subject % TEMPLATES[topic].length): StoryText {
  const company = COMPANIES[subject % COMPANIES.length]!;
  const product = PRODUCTS[(5 * Math.floor(subject / COMPANIES.length) + subject % COMPANIES.length) % PRODUCTS.length]!;
  const version = VERSIONS[topic][subject % VERSIONS[topic].length]!;
  const [headline, title, summary] = TEMPLATES[topic][template]!;
  const owner = company.replaceAll(' ', '');
  const slots: Record<string, string> = {
    c: company, p: product, v: version, repo: `${owner.toLowerCase()}/${product.toLowerCase()}`, other: COMPANIES[(subject + 5) % COMPANIES.length]!,
  };
  // Words come from a hash, not from `subject % length`, or every Story with one template would read the same.
  let mix = Math.imul(subject + 1, 2654435761) >>> 0;
  for (const [name, words] of Object.entries(WORDS)) {
    slots[name] = words[mix % words.length]!;
    mix = Math.imul(mix ^ 0x9e3779b9, 2654435761) >>> 0;
  }
  return {
    company, owner, product, version, slug: owner.toLowerCase(), handle: company.split(' ')[0]!.toLowerCase(),
    headline: fill(headline, slots), title: fill(title, slots), summary: fill(summary, slots),
  };
}

const postUrl = (text: StoryText): string => `https://${text.slug}.example/posts/${text.product.toLowerCase()}-${text.version.toLowerCase()}`;

/** Paths of huggingface.co that are pages of the site, not a model. */
const HF_PAGES = ['blog', 'papers', 'docs', 'models', 'datasets', 'spaces'];

/** As the pipeline stores a link: only http(s) is canonical, and a repo or model page is an identity. */
function linkIdentity(url: string | null): { canonical_url: string | null; repo: string | null; hf_model: string | null } {
  if (!url || !/^https?:\/\//.test(url)) return { canonical_url: null, repo: null, hf_model: null };
  const match = /^https:\/\/(github|huggingface)\.com\/([^/]+)\/([^/?#]+)/i.exec(url);
  const site = match?.[1]?.toLowerCase();
  const owner = match?.[2]?.toLowerCase();
  const name = match?.[3]?.toLowerCase();
  const [repoOwner, modelOwner] = site === 'github' ? [owner, undefined] : [undefined, owner];
  return {
    canonical_url: url,
    repo: repoOwner && name ? `${repoOwner}/${name}` : null,
    hf_model: modelOwner && name && !HF_PAGES.includes(modelOwner) ? `${modelOwner}/${name}` : null,
  };
}

/** Up to `count` different Sources of a Topic, oldest first. */
function pick(pool: readonly string[], start: number, count: number): string[] {
  const sources = Array.from({ length: Math.min(count, pool.length) }, (_, offset) => pool[(start + offset) % pool.length]!);
  // A key name must appear in an Item's text, and the text of an X Item is never shown: a one-Item Story never uses X alone.
  if (sources[0] === 'x') {
    if (sources.length === 1) sources[0] = 'hn';
    else sources.push(sources.shift()!);
  }
  return sources;
}

function rssSite(sourceId: string): string {
  const site = RSS_SITES[sourceId];
  if (site === undefined) throw new Error(`No site for the rss Source ${sourceId}`);
  return site;
}

interface ItemSpec { source: string; title?: string; url?: string | null; trackedOnly?: boolean; removed?: boolean }
interface StorySpec {
  id: string;
  topic: Topic;
  text: StoryText;
  /** Slot in which the first Item arrived. */
  birth: number;
  hot: number;
  /** One Item per following run, oldest first. */
  items: readonly ItemSpec[];
  /** More runs with activity after the last Item. */
  activitySlots?: number;
  published?: boolean;
  /** false: never summarized, so no Headline. */
  summarized?: boolean;
  summaryMode?: SummaryMode;
  closed?: boolean;
  pinned?: boolean;
  hidden?: boolean;
  previous?: string;
  relevant?: boolean;
  relevanceScore?: number;
  verdictScore?: number | null;
}
interface Built { story: StoryRow; items: ItemRow[]; keys: StoryKeyRow[]; bumps: BumpRow[] }

/** Sample rows for a local database at `now` (epoch milliseconds). */
export function sampleData(now: number): SampleData {
  const lastSlot = Math.floor((now - RUN_END_MS) / RUN_MS) * RUN_MS;
  const firstSlot = lastSlot - (RUN_WINDOW_SLOTS - 1) * RUN_MS;
  const runId = (slot: number): string => new Date(slot).toISOString().slice(0, 13);
  const runNow = (slot: number): number => slot + RUN_NOW_MS;
  const ago = (slots: number): number => lastSlot - slots * RUN_MS;
  const byId = new Map(SOURCES.map(source => [source.id, source]));
  const identityOf = (item: ItemRow): string => {
    const source = byId.get(item.source_id)!;
    return source.kind === 'rss' ? source.publisher! : source.id;
  };

  const runs: RunRow[] = [];
  for (let slot = firstSlot, index = 0; slot <= lastSlot; slot += RUN_MS, index += 1) {
    runs.push({
      id: runId(slot), scheduled_for: slot, started_at: slot + RUN_START_MS, finished_at: slot + RUN_END_MS,
      status: 'completed', lease_until: 0, stage: 'alerted', config_version: '5eedc0de',
      stats: JSON.stringify({ storiesCreated: index % 4, storiesBumped: 3 + (index % 7), storiesPublished: index % 3 }),
    });
  }

  let counter = 0;

  function item(spec: StorySpec, entry: ItemSpec, order: number): ItemRow {
    const n = counter;
    counter += 1;
    const { text } = spec;
    const source = byId.get(entry.source)!;
    const firstSeenAt = runNow(spec.birth + order * RUN_MS);
    const repo = `${text.slug}/${text.product.toLowerCase()}`;
    const model = `${text.owner}/${text.product}-${text.version}`;
    const paper = n.toString(16).padStart(24, '0');
    const post = `18${String(n).padStart(17, '0')}`;
    const tasks = WORDS.task!;
    const defaultUrl: Record<Kind, () => string> = {
      hn: () => spec.topic === 'Repos' ? `https://github.com/${text.owner}/${text.product}` : postUrl(text),
      hf_models: () => `https://huggingface.co/${model}`,
      hf_papers: () => `https://huggingface.co/papers/${paper}`,
      x: () => `https://x.com/${text.handle}/status/${post}`,
      github: () => `https://github.com/${text.owner}/${text.product}`,
      rss: () => `${rssSite(source.id)}${text.slug}-${text.product.toLowerCase()}-${text.version.toLowerCase()}`,
    };
    const url = entry.url === undefined ? defaultUrl[source.kind]() : entry.url;
    const link = linkIdentity(url);
    const common: Pick<ItemRow, 'id' | 'source_id' | 'url' | 'first_seen_at' | 'backfill' | 'story_id' | 'embed_attempts' | 'text_cleared_at'> = {
      id: itemId(n), source_id: source.id, url, first_seen_at: firstSeenAt, backfill: 0, story_id: spec.id, embed_attempts: 0, text_cleared_at: null,
    };
    let row: ItemRow;
    switch (source.kind) {
      case 'hn':
        row = { ...common, source_key: String(48_000_000 + n), canonical_url: link.canonical_url, repo: link.repo, hf_model: link.hf_model,
          title: entry.title ?? text.title, excerpt: null, author: null, published_at: firstSeenAt - (1 + (n % 4)) * HOUR, removed_at: null, tracked_only: 0 };
        break;
      case 'hf_models':
        row = { ...common, source_key: model, canonical_url: url, repo: null, hf_model: model.toLowerCase(), title: model, excerpt: SAMPLE.excerpt,
          author: null, published_at: firstSeenAt - 3 * HOUR, removed_at: null, tracked_only: 0 };
        break;
      case 'hf_papers':
        row = { ...common, source_key: paper, canonical_url: url, repo: null, hf_model: null,
          title: fill(PAPERS[n % PAPERS.length]!, { p: text.product, task: tasks[n % tasks.length]! }), excerpt: SAMPLE.excerpt,
          author: null, published_at: firstSeenAt - 6 * HOUR, removed_at: null, tracked_only: 0 };
        break;
      case 'x':
        row = { ...common, source_key: post, canonical_url: url, repo: null, hf_model: null, title: SAMPLE.xTitle, excerpt: null,
          author: text.handle, published_at: firstSeenAt - HOUR / 2, removed_at: null, tracked_only: 0 };
        break;
      case 'github':
        row = { ...common, source_key: repo, canonical_url: url, repo, hf_model: null, title: `${text.owner}/${text.product}`, excerpt: SAMPLE.excerpt,
          author: null, published_at: firstSeenAt - 20 * HOUR, removed_at: null, tracked_only: entry.trackedOnly ? 1 : 0 };
        break;
      case 'rss':
        row = { ...common, source_key: url ?? `urn:lexer:${n}`, canonical_url: link.canonical_url, repo: null, hf_model: null,
          title: source.id === 'rss:github-changelog' ? `Changelog: ${entry.title ?? text.title}` : entry.title ?? text.title, excerpt: SAMPLE.excerpt,
          author: null, published_at: firstSeenAt - 2 * HOUR, removed_at: null, tracked_only: 0 };
        break;
    }
    if (entry.removed) {
      row.title = '';
      row.excerpt = null;
      row.removed_at = firstSeenAt + RUN_MS;
    }
    return row;
  }

  function score(items: readonly ItemRow[], hot: number): { hot_score: number; hot_breakdown: string } {
    const first = new Map<string, string>();
    for (const row of items) {
      if (row.removed_at === null && row.tracked_only === 0 && !first.has(identityOf(row))) first.set(identityOf(row), row.source_id);
    }
    const sourceIds = [...first.values()];
    const cents = Math.round(hot * 100);
    const share = SHARE[Math.min(sourceIds.length, SHARE.length) - 1]!;
    const parts: Record<string, number> = {};
    let rest = cents;
    sourceIds.forEach((sourceId, index) => {
      const part = index === sourceIds.length - 1 ? rest : Math.round(cents * share[index]!);
      rest -= part;
      parts[sourceId] = part / 100;
    });
    return { hot_score: cents / 100, hot_breakdown: JSON.stringify(parts) };
  }

  function build(spec: StorySpec): Built {
    const items = spec.items.map((entry, order) => item(spec, entry, order));
    const createdAt = runNow(spec.birth);
    const lastSlotTime = spec.birth + (items.length - 1 + (spec.activitySlots ?? 0)) * RUN_MS;
    // Nothing is summarized before it is Published, so an unpublished Story has no Headline.
    const summarized = spec.summarized !== false && spec.published !== false;
    const published = spec.published !== false;
    const linksOnly = spec.summaryMode === 'links_only';
    const identities = [...new Set(items.filter(row => row.removed_at === null).map(identityOf))].sort();
    // A key name is kept only when an Item's own text contains it.
    const titles = items.map(row => row.title.toLowerCase()).join('\n');
    const keyNames = [spec.text.company, spec.text.product].filter(name => titles.includes(name.toLowerCase()));
    const { hot_score, hot_breakdown } = score(items, spec.hot);
    const story: StoryRow = {
      id: spec.id,
      state: spec.closed ? 'closed' : 'active',
      created_at: createdAt,
      anchor_item_id: items[0]!.id,
      previous_story_id: spec.previous ?? null,
      last_activity_at: runNow(lastSlotTime),
      closed_at: spec.closed ? runNow(lastSlotTime + CLOSE_AFTER_SLOTS * RUN_MS) : null,
      hot_score,
      hot_breakdown,
      relevant: spec.relevant === false ? 0 : 1,
      relevance_score: spec.relevanceScore ?? Math.round((0.55 + (counter % 9) * 0.05) * 100) / 100,
      verdict_score: spec.verdictScore ?? null,
      published_at: published ? createdAt : null,
      pinned: spec.pinned ? 1 : 0,
      hidden: spec.hidden ? 1 : 0,
      merged_into: null,
      headline: summarized ? spec.text.headline : null,
      summary: summarized && !linksOnly ? spec.text.summary : null,
      topic: summarized ? spec.topic : null,
      key_names: summarized ? JSON.stringify(linksOnly ? [] : keyNames) : null,
      summary_mode: summarized ? spec.summaryMode ?? 'haiku' : 'none',
      summary_sources: JSON.stringify(summarized ? identities : []),
      summarized_at: summarized ? spec.birth + 160_000 : null,
      summary_failures: 0,
    };
    const bumps: BumpRow[] = items.map((_, order) => {
      const slot = spec.birth + order * RUN_MS;
      const sources = [...new Set(items.slice(0, order + 1).map(row => row.source_id))].sort();
      return { story_id: spec.id, run_id: runId(slot), at: runNow(slot), reason: 'new_item', sources: JSON.stringify(sources) };
    });
    const everySource = JSON.stringify([...new Set(items.map(row => row.source_id))].sort());
    for (let extra = 1; extra <= (spec.activitySlots ?? 0); extra += 1) {
      const slot = lastSlotTime - (spec.activitySlots! - extra) * RUN_MS;
      bumps.push({ story_id: spec.id, run_id: runId(slot), at: runNow(slot), reason: 'activity', sources: everySource });
    }
    const keys: StoryKeyRow[] = [];
    const seen = new Set<string>();
    for (const row of items) {
      for (const [kind, key] of [['url', row.canonical_url], ['repo', row.repo], ['model', row.hf_model]] as const) {
        if (key && !seen.has(`${kind}:${key}`)) {
          seen.add(`${kind}:${key}`);
          keys.push({ kind, key, story_id: spec.id });
        }
      }
    }
    return { story, items, keys, bumps };
  }

  /** The effect of an Admin Merge: Items, keys and Bumps move, and one Bump stays per run. */
  function merge(closing: Built, survivor: Built, slot: number): void {
    closing.story = { ...closing.story, state: 'closed', closed_at: runNow(slot), pinned: 0, merged_into: survivor.story.id };
    for (const row of closing.items) row.story_id = survivor.story.id;
    survivor.items.push(...closing.items);
    closing.items = [];
    for (const bump of closing.bumps) {
      const staying = survivor.bumps.find(row => row.run_id === bump.run_id);
      if (!staying) {
        survivor.bumps.push({ ...bump, story_id: survivor.story.id });
        continue;
      }
      staying.reason = staying.reason === 'new_item' || bump.reason === 'new_item' ? 'new_item' : 'activity';
      staying.sources = JSON.stringify([...new Set([...JSON.parse(staying.sources) as string[], ...JSON.parse(bump.sources) as string[]])].sort());
    }
    closing.bumps = [];
    survivor.bumps.sort((left, right) => left.at - right.at);
    const taken = new Set(survivor.keys.map(key => `${key.kind}:${key.key}`));
    for (const key of closing.keys) {
      if (!taken.has(`${key.kind}:${key.key}`)) survivor.keys.push({ ...key, story_id: survivor.story.id });
      taken.add(`${key.kind}:${key.key}`);
    }
    closing.keys = [];
    survivor.story.last_activity_at = Math.max(survivor.story.last_activity_at, closing.story.last_activity_at);
    survivor.story.previous_story_id ??= closing.story.previous_story_id;
  }

  const built: Built[] = [];
  const add = (spec: StorySpec): void => {
    built.push(build(spec));
  };
  // Stories that share a subject are about one event: a Merge, a recurrence or a pair to Merge.
  const text = (topic: Topic, subject: number, template?: number): StoryText => storyText(topic, 100 + subject, template);

  const hiddenText = text('Models', 2);
  const hidden = build({ id: SAMPLE.hiddenStoryId, topic: 'Models', text: hiddenText, birth: ago(3), hot: 3.9,
    items: [{ source: 'hf-models' }, { source: 'rss:huggingface' }, { source: 'x' }], hidden: true });
  const mergedIntoHidden = build({ id: SAMPLE.mergedIntoHiddenStoryId, topic: 'Models', text: text('Models', 2, 1), birth: ago(4), hot: 1.8,
    items: [{ source: 'hn' }, { source: 'x' }] });
  merge(mergedIntoHidden, hidden, ago(0));
  built.push(hidden, mergedIntoHidden);

  const chain = (template: number): StoryText => text('Models', 3, template);
  const chainStart = build({ id: SAMPLE.mergedStoryId, topic: 'Models', text: chain(0), birth: ago(6), hot: 2.2, items: [{ source: 'hn' }, { source: 'x' }] });
  const chainMiddle = build({ id: SAMPLE.mergeChainMiddleId, topic: 'Models', text: chain(1), birth: ago(7), hot: 2.6, items: [{ source: 'hf-models' }, { source: 'rss:huggingface' }] });
  const chainEnd = build({ id: SAMPLE.mergeSurvivorId, topic: 'Models', text: chain(2), birth: ago(8), hot: 2.4, items: [{ source: 'hf-papers' }, { source: 'x' }], activitySlots: 3 });
  merge(chainStart, chainMiddle, ago(2));
  merge(chainMiddle, chainEnd, ago(1));
  built.push(chainEnd, chainMiddle, chainStart);

  const recurrent = (template: number): StoryText => text('Repos', 5, template);
  add({ id: SAMPLE.previousClosedStoryId, topic: 'Repos', text: recurrent(1), birth: ago(120), hot: 1.2, items: [{ source: 'hn' }, { source: 'github' }], closed: true });
  add({ id: SAMPLE.previousStoryId, topic: 'Repos', text: recurrent(2), birth: ago(8), hot: 1.6,
    items: [{ source: 'hn' }, { source: 'rss:github-changelog' }], activitySlots: 1, previous: SAMPLE.previousClosedStoryId });
  add({ id: SAMPLE.previousHiddenStoryId, topic: 'Models', text: text('Models', 2, 3), birth: ago(1), hot: 1.9,
    items: [{ source: 'hn', url: `https://huggingface.co/${hiddenText.owner}/${hiddenText.product}-${hiddenText.version}` }, { source: 'x' }],
    previous: SAMPLE.hiddenStoryId });
  add({ id: SAMPLE.previousMergedStoryId, topic: 'Models', text: text('Models', 3, 4), birth: ago(9), hot: 1.4,
    items: [{ source: 'hn', url: postUrl(chain(0)) }, { source: 'github' }], previous: SAMPLE.mergedStoryId });

  add({ id: SAMPLE.noHeadlineStoryId, topic: 'Tools', text: text('Tools', 6), birth: ago(3), hot: 1.3, items: [{ source: 'hn' }, { source: 'rss:github' }], summarized: false });
  add({ id: SAMPLE.unpublishedHotStoryId, topic: 'Security', text: text('Security', 7), birth: ago(2), hot: 3.6,
    items: [{ source: 'hn' }, { source: 'x' }], published: false, relevant: false, relevanceScore: -0.42, verdictScore: 12 });
  add({ id: SAMPLE.unpublishedLowStoryId, topic: 'Industry', text: text('Industry', 8), birth: ago(6), hot: 0.2, items: [{ source: 'hn' }], published: false });

  const links = text('Tools', 9);
  add({ id: SAMPLE.linksOnlyStoryId, topic: 'Tools', birth: ago(7), hot: 0.8, items: [{ source: 'hn', url: null }, { source: 'github' }], summaryMode: 'links_only',
    text: { ...links, headline: `How are you handling workspace caching with ${links.product} ${links.version}`,
      title: `Ask HN: How are you handling workspace caching with ${links.product} ${links.version}?` } });
  add({ id: SAMPLE.allSourcesStoryId, topic: 'Models', text: text('Models', 10), birth: ago(5), hot: 3.2, verdictScore: 91,
    items: [{ source: 'hn' }, { source: 'hf-models' }, { source: 'hf-papers' }, { source: 'rss:huggingface' }, { source: 'x' }, { source: 'github' }] });
  add({ id: SAMPLE.trackedRepoStoryId, topic: 'Repos', text: text('Repos', 11), birth: ago(10), hot: 1.5,
    items: [{ source: 'hn' }, { source: 'github', trackedOnly: true }, { source: 'x' }] });
  add({ id: SAMPLE.samePublisherStoryId, topic: 'Repos', text: text('Repos', 12), birth: ago(12), hot: 1.1,
    items: [{ source: 'hn' }, { source: 'rss:github' }, { source: 'rss:github-changelog' }, { source: 'github' }] });

  const markup = text('Tools', 13);
  add({ id: SAMPLE.htmlStoryId, topic: 'Tools', birth: ago(5), hot: 2.6, items: [{ source: 'hn' }, { source: 'rss:github', url: 'javascript:alert(1)' }],
    text: { ...markup, headline: `${markup.company} adds ${MARKUP} handling to ${markup.product} ${markup.version}`,
      title: `${markup.product} ${markup.version}: ${MARKUP} are escaped by default`,
      summary: `${markup.company} has released ${markup.product} ${markup.version}, which escapes script tags and quotes in generated reports. The update is available now for Linux.` } });
  add({ id: SAMPLE.manyBumpsStoryId, topic: 'Tools', text: text('Tools', 14), birth: ago(39), hot: 2.9, activitySlots: 36,
    items: [{ source: 'hn' }, { source: 'x' }, { source: 'github' }, { source: 'rss:github', removed: true }] });

  const [mergeLeft, mergeRight] = SAMPLE.mergeCandidates;
  // The first and the last Industry template tell of one funding round in different words.
  add({ id: mergeLeft, topic: 'Industry', text: text('Industry', 4, 0), birth: ago(3), hot: 2.4, verdictScore: 84, items: [{ source: 'hn' }, { source: 'x' }] });
  add({ id: mergeRight, topic: 'Industry', text: text('Industry', 4, 5), birth: ago(2), hot: 1.1, verdictScore: 72, items: [{ source: 'rss:github' }, { source: 'github' }] });

  add({ id: SAMPLE.pinnedStoryId, topic: 'Tools', text: text('Tools', 0), birth: ago(16), hot: 0.3, verdictScore: 78, items: [{ source: 'hn' }, { source: 'x' }], activitySlots: 2, pinned: true });
  add({ id: SAMPLE.closedPinnedStoryId, topic: 'Tools', text: text('Tools', 1), birth: ago(80), hot: 0.5, items: [{ source: 'hn' }, { source: 'github' }], closed: true, pinned: true });
  add({ id: SAMPLE.hiddenPinnedStoryId, topic: 'Tools', text: text('Tools', 15), birth: ago(10), hot: 1.4, items: [{ source: 'hn' }, { source: 'rss:github' }], hidden: true, pinned: true });

  for (let i = 0; i < BULK_COUNT; i += 1) {
    const topic = TOPIC_CYCLE[i % TOPIC_CYCLE.length]!;
    const age = AGE_SLOTS[i % AGE_SLOTS.length]!;
    const count = Math.min(ITEM_COUNTS[i % ITEM_COUNTS.length]!, age + 1);
    // A Hot score decays with age: a week-old Story keeps at most a third of its rise.
    const rise = 3.8 * ((i * 37) % 100) / 100 * (0.3 + 0.7 * (1 - age / 60));
    add({
      id: storyId(101 + i), topic, text: storyText(topic, i), birth: ago(age), items: pick(POOLS[topic], i, count).map(source => ({ source })),
      hot: Math.round((0.2 + rise) * 100) / 100,
      activitySlots: Math.min(i % 3, age + 1 - count),
    });
  }
  for (let i = 0; i < CLOSED_COUNT; i += 1) {
    const topic = TOPIC_CYCLE[i % TOPIC_CYCLE.length]!;
    add({ id: storyId(201 + i), topic, text: storyText(topic, 70 + i), birth: ago(72 + (i % 6) * 8), hot: 0.2 + (i % 5) * 0.1,
      items: pick(POOLS[topic], i, 1 + (i % 3)).map(source => ({ source })), closed: true });
  }

  return {
    sources: SOURCES,
    runs,
    items: built.flatMap(entry => entry.items),
    stories: built.map(entry => entry.story),
    story_keys: built.flatMap(entry => entry.keys),
    bumps: built.flatMap(entry => entry.bumps),
  };
}
