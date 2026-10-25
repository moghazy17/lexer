import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const key = process.argv[2];
if (!key || process.argv.length !== 3) throw new Error('Usage: npm run clear-item -- <item id | source:key>');
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const where = key.includes(':') ? `source_id || ':' || source_key = ${literal(key)}` : `id = ${literal(key)}`;
const sql = `UPDATE items SET removed_at = COALESCE(removed_at, ${Date.now()}), title = '', excerpt = NULL WHERE ${where};`;
const require = createRequire(import.meta.url);
const wrangler = join(dirname(require.resolve('wrangler/package.json')), 'bin/wrangler.js');
const result = spawnSync(process.execPath, [wrangler, 'd1', 'execute', 'lexer', '--remote', '--command', sql], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
