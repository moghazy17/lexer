import { expect, it } from 'vitest';
import sources from '../../seed/sources.json';
import { GithubSource } from '../../src/sources/github.js';
import { HfModelsSource } from '../../src/sources/hfModels.js';
import { HfPapersSource } from '../../src/sources/hfPapers.js';
import { HnSource } from '../../src/sources/hn.js';
import { XSource } from '../../src/sources/x.js';

// Items are stored under the seeded Source id, so each adapter's id must be that id, not its kind.
it('gives every single-instance adapter the id its kind has in seed/sources.json', () => {
  const adapters = { hn: new HnSource(0), hf_models: new HfModelsSource(''), hf_papers: new HfPapersSource(''),
    x: new XSource('', []), github: new GithubSource('') };
  for (const [kind, adapter] of Object.entries(adapters)) {
    expect(adapter.id, kind).toBe(sources.find(source => source.kind === kind)?.id);
  }
});
