import { expect, it } from 'vitest';
import { canonicalize } from '../../src/domain/canonicalUrl.js';

it.each([
  ['HTTPS://WWW.Example.COM/Path/#fragment', { canonicalUrl: 'https://example.com/Path' }],
  ['https://example.com/?z=2&utm_source=x&utm_medium=y&ref=a&ref_src=b&fbclid=c&gclid=d&si=e&a=1', { canonicalUrl: 'https://example.com?a=1&z=2' }],
  ['https://github.com/Owner/Repo/issues/1', { canonicalUrl: 'https://github.com/Owner/Repo/issues/1', repo: 'owner/repo' }],
  ['https://huggingface.co/Org/Model', { canonicalUrl: 'https://huggingface.co/Org/Model', hfModel: 'org/model' }],
  ['https://arxiv.org/pdf/2401.12345v3.pdf', { canonicalUrl: 'https://arxiv.org/abs/2401.12345' }],
  ['https://arxiv.org/abs/hep-th/9901001v2', { canonicalUrl: 'https://arxiv.org/abs/hep-th/9901001' }],
  ['invalid', {}], ['ftp://example.com/a', {}],
])('normalizes %s', (url, expected) => {
  expect(canonicalize(url)).toEqual(expected);
});

it.each(['topics/ai', 'features/actions', 'orgs/openai', 'settings/profile', 'Owner', 'search/code', 'collections/tools', 'marketplace/actions', 'login/oauth'])('rejects GitHub non-repo path %s', path => {
  expect(canonicalize(`https://github.com/${path}`).repo).toBeUndefined();
});

it.each(['papers/123', 'datasets/org/model', 'spaces/org/app', 'blog/title', 'docs/hub', 'Org'])('rejects HF non-model path %s', path => {
  expect(canonicalize(`https://huggingface.co/${path}`).hfModel).toBeUndefined();
});
