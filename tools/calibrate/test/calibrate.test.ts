import { describe, expect, it } from 'vitest';
import { expandGrid, parseLabels } from '../src/calibrate.js';
import { compareWithProduction } from '../src/check.js';
import { loadDump } from '../src/dump.js';
import { bCubed, measure, missedTargets, weeklyRange, type Label } from '../src/metrics.js';
import { replayGrid, type GridPoint, type PointOutcome } from '../src/replay.js';
import { axis, DAY, DumpFixture, HOUR, START } from './fixture.js';

const point: GridPoint = { tMatch: 0.8, tAnchor: 0.7, relevanceThreshold: 0, mapKnots: [[0, 0], [2, 0.35], [5, 1.4], [6, 1.5]], mapPreset: 'baseline', publishBar: 1, rssContribution: 0.9 };
const since = START - 1;

it('fills missing Relevance check, Find and Safety check settings in older dumps and preserves recorded settings', () => {
  const { db } = new DumpFixture();
  db.exec(`DELETE FROM settings WHERE key IN ('relevance.check_bar', 'relevance.pass_mark', 'relevance.max_checks_per_run', 'relevance.news_mark')
    OR (key LIKE 'publish.%' AND key <> 'publish.bar') OR key LIKE 'safety.%'`);
  const { config } = loadDump(db);
  expect(config.relevance).toMatchObject({ maxChecksPerRun: 40, newsMark: 60 });
  expect(config.publish).toMatchObject({ live: false, findsPerDay: 20, findsPerSource: 12, papersPerDay: 2, findMark: 55, newsPerDay: 3 });
  expect(config.safety).toEqual({ minAccountDays: 90, minStars: 100, maxForks: 2, maxFollowers: 3 });

  db.exec(`INSERT INTO settings (key, value, updated_at) VALUES ('relevance.max_checks_per_run', '0', 0),
    ('publish.finds_per_day', '8', 0)`);
  const recorded = loadDump(db).config;
  expect(recorded.relevance.maxChecksPerRun).toBe(0);
  expect(recorded.publish.findsPerDay).toBe(8);
});

function replayOne(fixture: DumpFixture, overrides: Partial<GridPoint> = {}): PointOutcome {
  return replayGrid(loadDump(fixture.db), [{ ...point, ...overrides }], since)[0]!;
}

describe('replay', () => {
  // Regression, found 2026-12-25: publish dates were read as text and lost, which gave wrong Hot scores.
  it('scores first sight from the publish date, not from when Lexer first saw the Item', () => {
    const observations = [[START, 200]] as const;
    const fresh = replayOne(new DumpFixture().run(START).item({ id: 'a', at: START, publishedAt: START - HOUR / 2, vector: axis(0), observations }));
    const old = replayOne(new DumpFixture().run(START).item({ id: 'a', at: START, publishedAt: START - 48 * HOUR, vector: axis(0), observations }));
    expect(fresh.finalHot.get('s_a')).toBeGreaterThan(old.finalHot.get('s_a')!);
  });

  it('drops an Item from scoring once it is removed at its Source', () => {
    const outcome = replayOne(new DumpFixture().run(START).run(START + 3 * HOUR)
      .item({ id: 'a', at: START, publishedAt: START, vector: axis(0), observations: [[START, 200]], removedAt: START + HOUR }));
    expect(outcome.finalHot.get('s_a')).toBe(0);
  });

  it('closes a Story after 7 days without activity and starts a new one when the link returns', () => {
    const fixture = new DumpFixture().item({ id: 'a', at: START, url: 'https://x.test/1', vector: axis(0), observations: [[START, 5]] })
      .item({ id: 'b', at: START + 9 * DAY, url: 'https://x.test/1', vector: axis(0), observations: [[START + 9 * DAY, 5]] });
    for (let day = 0; day <= 9; day += 1) fixture.run(START + day * DAY);
    const outcome = replayOne(fixture);
    expect(outcome.assignments.get('b')).toBe('s_b');
    expect(outcome.closed.has('s_a')).toBe(true);
  });

  it('keeps a Story open while its activity rises', () => {
    const fixture = new DumpFixture().item({ id: 'a', at: START, url: 'https://x.test/1', vector: axis(0), observations: [[START, 5], [START + 5 * DAY, 9]] })
      .item({ id: 'b', at: START + 9 * DAY, url: 'https://x.test/1', vector: axis(0) });
    for (let day = 0; day <= 9; day += 1) fixture.run(START + day * DAY);
    expect(replayOne(fixture).assignments.get('b')).toBe('s_a');
  });

  it('does not close a Story in a run where its Source failed', () => {
    const fixture = new DumpFixture().run(START).run(START + 8 * DAY, { failed: ['hn'] }).item({ id: 'a', at: START, vector: axis(0) });
    expect(replayOne(fixture).closed.has('s_a')).toBe(false);
  });

  it('waits for a missing embedding and skips the Item after the match window', () => {
    const fixture = new DumpFixture().run(START).run(START + 80 * HOUR).item({ id: 'a', at: START, vector: null, attempts: 1 });
    expect(replayOne(fixture).assignments.has('a')).toBe(false);
  });

  it('gives an Item its own Story once embedding attempts run out', () => {
    expect(replayOne(new DumpFixture().run(START).item({ id: 'a', at: START, vector: null, attempts: 3 })).assignments.get('a')).toBe('s_a');
  });

  it('does not count a tracked-only repo as another Source', () => {
    const build = (trackedOnly: boolean) => replayOne(new DumpFixture().run(START)
      .item({ id: 'a', at: START, publishedAt: START, repo: 'o/r', vector: axis(0), observations: [[START, 200]] })
      .item({ id: 'b', at: START, publishedAt: START, repo: 'o/r', source: 'github', trackedOnly, vector: axis(0), observations: [[START, 200]] })).finalHot.get('s_a')!;
    expect(build(true)).toBeLessThan(build(false));
  });

  it('replays a run that failed after matching, and leaves its Items waiting when it failed before', () => {
    const item = { id: 'a', at: START, vector: axis(0) };
    expect(replayOne(new DumpFixture().run(START, { status: 'failed', stage: 'matched' }).item(item)).assignments.size).toBe(1);
    expect(replayOne(new DumpFixture().run(START, { status: 'failed', stage: 'embedded' }).item(item)).assignments.size).toBe(0);
    expect(replayOne(new DumpFixture().run(START, { status: 'failed', stage: 'embedded' }).run(START + 3 * HOUR).item(item)).assignments.size).toBe(1);
  });

  it('starts from the Stories production had, without reopening closed ones', () => {
    const before = START - 2 * DAY;
    const build = (closedAt?: number) => replayOne(new DumpFixture().run(START)
      .item({ id: 'old', at: before, url: 'https://x.test/1', vector: axis(0), storyId: 's_old' }).story({ id: 's_old', anchor: 'old', at: before, closedAt })
      .item({ id: 'a', at: START, url: 'https://x.test/1', vector: axis(0) })).assignments.get('a');
    expect(build()).toBe('s_old');
    expect(build(START - DAY)).toBe('s_a');
  });

  it('publishes a lone lab post only when the RSS contribution reaches the bar', () => {
    const fixture = new DumpFixture().run(START).item({ id: 'a', at: START, source: 'rss:openai', vector: axis(0) });
    expect(replayOne(fixture, { rssContribution: 0.9, publishBar: 0.8 }).published).toHaveLength(1);
    expect(replayOne(fixture, { rssContribution: 0.7, publishBar: 0.8 }).published).toHaveLength(0);
  });

  it('publishes a Story once, and never one that fails the Relevance check', () => {
    const fixture = new DumpFixture().run(START).run(START + 3 * HOUR).item({ id: 'a', at: START, source: 'rss:openai', vector: axis(0) });
    expect(replayOne(fixture, { publishBar: 0.5 }).published).toEqual([{ storyId: 's_a', at: START }]);
    expect(replayOne(fixture, { publishBar: 0.5, relevanceThreshold: 0.4 }).published).toEqual([]);
  });

  it('gives each grid point the result it gets on its own', () => {
    const fixture = new DumpFixture().run(START).run(START + 3 * HOUR)
      .item({ id: 'a', at: START, source: 'rss:openai', vector: axis(0) }).item({ id: 'b', at: START, publishedAt: START, vector: axis(1), observations: [[START, 200], [START + 3 * HOUR, 900]] });
    const points = [point, { ...point, publishBar: 0.5 }, { ...point, rssContribution: 0.2, publishBar: 0.5 }, { ...point, tMatch: 0.9, relevanceThreshold: 0.4 }];
    const dump = loadDump(fixture.db);
    expect(replayGrid(dump, points, since)).toEqual(points.map(one => replayGrid(dump, [one], since)[0]));
  });
});

const label = (itemId: string, storyLabel: string, onTopic = true): Label => ({ itemId, storyLabel, onTopic });
function outcome(overrides: Partial<PointOutcome>): PointOutcome {
  return { assignments: new Map(), closed: new Set(), finalHot: new Map(), relevant: new Map(), published: [], runTimes: [START], ...overrides };
}

describe('metrics', () => {
  it('calculates B-cubed matching precision and recall', () => {
    expect(bCubed([{ expected: 'one', actual: 'a' }, { expected: 'one', actual: 'b' }, { expected: 'two', actual: 'b' }])).toMatchObject({ matchPrecision: 2 / 3, matchRecall: 2 / 3 });
  });

  it('counts a duplicate only when both Stories are Published', () => {
    const assignments = new Map([['a', 's1'], ['b', 's2']]);
    const labels = [label('a', 'event'), label('b', 'event')];
    expect(measure(outcome({ assignments }), labels).duplicateRate).toBeUndefined();
    expect(measure(outcome({ assignments, published: [{ storyId: 's1', at: START }] }), labels).duplicateRate).toBe(0);
    expect(measure(outcome({ assignments, published: [{ storyId: 's1', at: START }, { storyId: 's2', at: START }] }), labels).duplicateRate).toBe(1);
  });

  it('reports off-topic rejection and on-topic loss separately', () => {
    const assignments = new Map([['a', 's1'], ['b', 's2'], ['c', 's3'], ['d', 's4']]);
    const relevant = new Map([['s1', true], ['s2', false], ['s3', true], ['s4', false]]);
    const metrics = measure(outcome({ assignments, relevant }), [label('a', '1'), label('b', '2'), label('c', '3', false), label('d', '4', false)]);
    expect(metrics).toMatchObject({ offTopicRejected: 0.5, onTopicLost: 0.5 });
  });

  it('measures Published Stories per day over rolling weeks, ignoring the first day', () => {
    const runTimes = Array.from({ length: 11 }, (_, day) => START + day * DAY);
    const backlog = Array.from({ length: 500 }, (_, index) => ({ storyId: `old${index}`, at: START }));
    const steady = runTimes.slice(2).flatMap(at => Array.from({ length: 14 }, (_, index) => ({ storyId: `${at}-${index}`, at })));
    expect(weeklyRange([...backlog, ...steady], runTimes)).toEqual({ min: 14, max: 14 });
    expect(weeklyRange(steady, runTimes.slice(0, 5))).toBeUndefined();
  });

  it('names every missed target, including one that could not be measured', () => {
    const good = { labelled: 120, matchPrecision: 0.95, matchRecall: 0.95, matchF1: 0.95, duplicateRate: 0.01, offTopicRejected: 0.95, onTopicLost: 0.02, boundaryPairAccuracy: 1, weekly: { min: 12, max: 20 } };
    expect(missedTargets(good)).toEqual([]);
    expect(missedTargets({ ...good, offTopicRejected: undefined, weekly: { min: 12, max: 30 }, labelled: 40 })).toEqual(['labels', 'off-topic rejected', 'per day']);
  });
});

describe('inputs', () => {
  it('expands a named hot preset across flag grids', () => {
    expect(expandGrid({ 't-match': '0.8,0.9', 't-anchor': '0.7', relevance: '0', 'publish-bar': '1,2', 'hot-presets': 'baseline', rss: '0.7,0.9' })).toHaveLength(8);
  });

  it('rejects a label without a topic decision', () => {
    expect(() => parseLabels('{"item_id":"a","story_label":"x"}')).toThrow('label 1');
  });
});

describe('check against production', () => {
  it('reports agreement, and names an Item production grouped differently', () => {
    const fixture = new DumpFixture().run(START).item({ id: 'a', at: START, vector: axis(0), storyId: 's_a' }).story({ id: 's_a', anchor: 'a', at: START })
      .item({ id: 'b', at: START, vector: axis(1), storyId: 's_a' });
    expect(compareWithProduction(loadDump(fixture.db), since).grouping).toMatchObject({ compared: 2, agree: 1, examples: ['b'] });
  });
});
