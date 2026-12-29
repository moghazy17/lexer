import { expect, it } from 'vitest';

it('keeps Admin addresses out of public assets', () => {
  const assets = import.meta.glob('../../public/**/*', { query: '?url', import: 'default' });
  expect(Object.keys(assets).filter((path) => /\/admin/i.test(path))).toEqual([]);
});

it('keeps Admin routes out of prerendered assets', async () => {
  const pages = import.meta.glob<string>('../../src/pages/**/*', { query: '?raw', import: 'default' });
  const prerendered: string[] = [];
  for (const [path, load] of Object.entries(pages)) {
    if (!/^\.\.\/\.\.\/src\/pages\/admin(?:\/|\.|$)/i.test(path)) continue;
    if (/\bexport\s+(?:const|let|var)\s+prerender\s*(?::[^=]+)?=\s*true\b/.test(await load())) {
      prerendered.push(path);
    }
  }
  expect(prerendered).toEqual([]);
});
