/// <reference types="node" />
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleData, type SampleData } from './seedData.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const sqlFile = resolve(root, '.wrangler', 'seed.sql');
const usage = 'Usage: npm run seed:local [-- --persist-to <dir>]';

function fail(message: string): never {
  console.error(`seed: ${message}`);
  process.exit(1);
}

/** The only argument is the folder Playwright keeps its own local database in. */
function parseArgs(argv: readonly string[]): { persistTo?: string } {
  if (argv.length === 0) return {};
  const [flag, folder, ...rest] = argv;
  if (flag !== '--persist-to' || !folder || rest.length > 0) fail(`unexpected arguments. ${usage}`);
  const persistTo = resolve(folder);
  if (/["%]/.test(persistTo)) fail('--persist-to must be a folder path without " or %');
  return { persistTo };
}

function literal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return String(value);
  return `'${String(value).replaceAll("'", "''")}'`;
}

/** 50 rows a statement keeps each one far below the 100 KB D1 accepts. */
function insert<T extends object>(table: string, rows: readonly T[]): string[] {
  const columns = Object.keys(rows[0] ?? {});
  const statements: string[] = [];
  for (let offset = 0; offset < rows.length; offset += 50) {
    const values = rows.slice(offset, offset + 50).map(row => `  (${columns.map(column => literal(row[column as keyof T])).join(', ')})`);
    statements.push(`INSERT INTO ${table} (${columns.join(', ')}) VALUES\n${values.join(',\n')};`);
  }
  return statements;
}

function statements(data: SampleData, now: number): string[] {
  // Items reference their Story and a Story references its anchor Item, so Items go in first without one.
  const assign = data.stories.flatMap(({ id }) => {
    const ids = data.items.filter(item => item.story_id === id).map(item => literal(item.id));
    return ids.length ? [`UPDATE items SET story_id = ${literal(id)} WHERE id IN (${ids.join(', ')});`] : [];
  });
  return [
    // The same circle on the way out: Items stop pointing at Stories before either is deleted.
    'DELETE FROM admin_actions;', 'DELETE FROM bumps;', 'DELETE FROM story_keys;', 'UPDATE items SET story_id = NULL;',
    'DELETE FROM stories;', 'DELETE FROM items;', 'DELETE FROM runs;', 'DELETE FROM sources;',
    `INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('relevance.pass_mark', '50', ${now});`,
    ...insert('sources', data.sources),
    ...insert('runs', data.runs),
    ...insert('items', data.items.map(({ story_id: _storyId, ...item }) => item)),
    ...insert('stories', data.stories),
    ...insert('story_keys', data.story_keys),
    ...insert('bumps', data.bumps),
    ...assign,
  ];
}

/** Runs wrangler from apps/web against the local database only: `--local` is fixed, so nothing this script accepts can reach another database. */
function wrangler(args: readonly string[], persistTo: string | undefined): void {
  const full = ['wrangler', 'd1', ...args, '--local', ...(persistTo ? ['--persist-to', persistTo] : [])];
  // Without a terminal wrangler answers its own prompts, including the one before migrations.
  const options = { cwd: root, encoding: 'utf8', stdio: 'pipe' } as const;
  // Windows starts npx through cmd.exe, which takes one command line instead of an argument list.
  const result = process.platform === 'win32'
    ? spawnSync(full.map(arg => (/^[\w.:/\\=-]+$/.test(arg) ? arg : `"${arg}"`)).join(' '), { ...options, shell: true })
    : spawnSync('npx', full, options);
  if (result.error) fail(`could not start wrangler: ${result.error.message}`);
  if (result.status !== 0) {
    process.stderr.write(`${result.stdout}${result.stderr}`);
    fail(`wrangler d1 ${args.join(' ')} failed`);
  }
}

const { persistTo } = parseArgs(process.argv.slice(2));
const now = Date.now();
const data = sampleData(now);
mkdirSync(dirname(sqlFile), { recursive: true });
writeFileSync(sqlFile, `${statements(data, now).join('\n')}\n`);
wrangler(['migrations', 'apply', 'lexer'], persistTo);
wrangler(['execute', 'lexer', '--file', sqlFile], persistTo);
console.log(`Seeded ${data.stories.length} Stories, ${data.items.length} Items, ${data.bumps.length} Bumps and ${data.runs.length} runs into the local database${persistTo ? ` in ${persistTo}` : ''}.`);
