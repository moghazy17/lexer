import { cpuUsage, memoryUsage, version as nodeVersion } from 'node:process';
import { performance } from 'node:perf_hooks';
import { beforeAll, test, expect } from 'vitest';
import { advance, type EngineInput } from '../../src/domain/storyEngine.js';
import { MATCH_WINDOW_MS } from '../../src/domain/matching.js';
import { arrival, cfg, input, now, story, version } from '../domain/helpers/storyEngine.js';

const SEED = 0x20261025;
const STORY_COUNT = 2_000;
const CANDIDATE_COUNT = 7_200;
const ARRIVAL_COUNT = 300;
const DIMENSIONS = 1024;

function buildInput(): EngineInput {
  let state = SEED;
  function random(): number {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  }
  function randomVector(): Float32Array {
    const vector = new Float32Array(DIMENSIONS);
    let squaredNorm = 0;
    for (let i = 0; i < vector.length; i++) {
      vector[i] = random() * 2 - 1;
      squaredNorm += vector[i]! * vector[i]!;
    }
    const norm = Math.sqrt(squaredNorm);
    for (let i = 0; i < vector.length; i++) vector[i] = vector[i]! / norm;
    return vector;
  }

  const sizes = Array<number>(STORY_COUNT).fill(1);
  for (let remaining = CANDIDATE_COUNT - STORY_COUNT; remaining > 0;) {
    const index = Math.floor(random() * STORY_COUNT);
    if (sizes[index]! < 10) {
      sizes[index] = sizes[index]! + 1;
      remaining--;
    }
  }
  const stories = sizes.map((size, index) => {
    const facts = Array.from({ length: size }, (_, itemIndex) => {
      const firstSeenAt = now - Math.floor(random() * MATCH_WINDOW_MS);
      return arrival(`candidate_${index}_${itemIndex}`, {
        firstSeenAt, vector: randomVector(),
        observations: [{ at: firstSeenAt, activity: 10 }, { at: now, activity: 100 }],
      });
    });
    const anchor = facts[0]!;
    return story(`story_${index}`, {
      anchorItemId: anchor.id,
      anchor: { vector: anchor.vector!, vectorVersion: version },
      items: facts.map(item => ({ itemId: item.id, at: item.firstSeenAt,
        vector: item.vector!, vectorVersion: version })),
      itemFacts: facts.map(({ vector: _vector, ...item }) => item),
    });
  });
  return input({ stories, arrivals: Array.from({ length: ARRIVAL_COUNT }, (_, index) =>
    arrival(`arrival_${index}`, { vector: randomVector() })) });
}

let engineInput: EngineInput;

beforeAll(() => {
  const beforeInput = memoryUsage();
  engineInput = buildInput();
  const afterInput = memoryUsage();
  expect(engineInput.stories).toHaveLength(STORY_COUNT);
  expect(engineInput.stories.reduce((count, story) => count + story.items.length, 0)).toBe(CANDIDATE_COUNT);
  expect(engineInput.arrivals).toHaveLength(ARRIVAL_COUNT);

  const startCpu = cpuUsage();
  const startWall = performance.now();
  const result = advance(engineInput, cfg, now);
  const wallMs = performance.now() - startWall;
  const cpu = cpuUsage(startCpu);
  const afterAdvance = memoryUsage();
  expect(result.assignments).toHaveLength(ARRIVAL_COUNT);
  // Random unrelated arrivals must take the similarity scan, with no identity shortcuts.
  expect(result.newStories).toHaveLength(ARRIVAL_COUNT);
  const checkpoints = { beforeInput, afterInput, afterAdvance };
  console.log(JSON.stringify({
    node: nodeVersion, seed: SEED, stories: STORY_COUNT, candidates: CANDIDATE_COUNT,
    arrivals: ARRIVAL_COUNT, dimensions: DIMENSIONS,
    cpuMs: (cpu.user + cpu.system) / 1000, wallMs,
    memoryBytes: Object.fromEntries(Object.entries(checkpoints).map(([name, memory]) =>
      [name, { heapUsed: memory.heapUsed, rss: memory.rss, arrayBuffers: memory.arrayBuffers }])),
    // Checkpoint maxima are sampled peaks; synchronous advance cannot be polled by a timer.
    sampledPeakBytes: {
      heapUsed: Math.max(...Object.values(checkpoints).map(memory => memory.heapUsed)),
      rss: Math.max(...Object.values(checkpoints).map(memory => memory.rss)),
    },
  }, null, 2));
}, 120_000);

test('advance: 300 arrivals against 7,200 vectors in 2,000 active Stories', { timeout: 120_000 }, async ({ bench }) => {
  await bench('advance', () => {
    advance(engineInput, cfg, now);
  }).run({ iterations: 3, time: 1, warmupIterations: 1, warmupTime: 1 });
});
