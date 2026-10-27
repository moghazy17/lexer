import { describe, expect, it } from 'vitest';
import { toRawItem } from '../../src/sources/source.js';

describe('toRawItem', () => {
  it('strips markup and decodes entities while enforcing field limits', () => {
    const item = toRawItem({ sourceId: 'watchlist', sourceKind: 'x', sourceKey: 'a', title: `<b>&amp;&lt;&gt;&quot;&#39;${'x'.repeat(300)}</b>`, excerpt: `<i>${'y'.repeat(1_100)}</i>`, author: 'alice' });
    expect(item?.title).toHaveLength(300);
    expect(item?.excerpt).toHaveLength(1_000);
    expect(item?.author).toBe('alice');
    expect(toRawItem({ sourceId: 'x', sourceKind: 'hn', sourceKey: 'a', title: 'T', author: 'no' })).not.toHaveProperty('author');
  });
  it('rejects records without their source identity or title', () => {
    expect(toRawItem({ sourceId: 'hn', sourceKind: 'hn', title: 'T' })).toBeUndefined();
    expect(toRawItem({ sourceId: 'hn', sourceKind: 'hn', sourceKey: 'a' })).toBeUndefined();
  });
});
