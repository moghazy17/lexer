import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface SourceRow { id: string; kind: string; name: string; publisher?: string; url?: string; enabled: number }
interface ReferenceRow { polarity: string; group: string; text: string }

function json<T>(name: string): T {
  return JSON.parse(readFileSync(join('seed', name), 'utf8')) as T;
}

function literal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return String(value);
  return `'${String(value).replaceAll("'", "''")}'`;
}

function insert(table: string, columns: readonly string[], values: readonly unknown[], conflict: string): string {
  return `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${values.map(literal).join(', ')}) ON CONFLICT ${conflict};`;
}

const now = Date.now();
const settings = json<Record<string, unknown>>('settings.json');
const sources = json<SourceRow[]>('sources.json');
const watchlist = json<string[]>('watchlist.json');
const references = json<ReferenceRow[]>('relevance_references.json');
const sql = [
  ...Object.entries(settings).map(([key, value]) => insert('settings', ['key', 'value', 'updated_at'], [key, JSON.stringify(value), now], '(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')),
  ...sources.map((source) => insert('sources', ['id', 'kind', 'name', 'publisher', 'url', 'enabled', 'consecutive_failures', 'alert_open'], [source.id, source.kind, source.name, source.publisher, source.url, source.enabled, 0, 0], '(id) DO UPDATE SET kind = excluded.kind, name = excluded.name, publisher = excluded.publisher, url = excluded.url, enabled = excluded.enabled')),
  ...watchlist.map((handle) => insert('watchlist', ['handle', 'added_at'], [handle, now], '(handle) DO NOTHING')),
  ...references.map((reference, index) => insert('relevance_references', ['id', 'polarity', '"group"', 'text'], [`seed-${index + 1}`, reference.polarity, reference.group, reference.text], '(id) DO UPDATE SET polarity = excluded.polarity, "group" = excluded."group", text = excluded.text, vector = CASE WHEN text = excluded.text THEN vector END, model_version = CASE WHEN text = excluded.text THEN model_version END')),
];
// --missing-settings: only the settings rows production lacks, leaving tuned values alone (settings:sync).
const missingSettings = Object.entries(settings).map(([key, value]) => insert('settings', ['key', 'value', 'updated_at'], [key, JSON.stringify(value), now], '(key) DO NOTHING'));
// Applied through wrangler by the seed:local and settings:sync npm scripts.
const [file, lines] = process.argv.includes('--missing-settings') ? [join('seed', '.settings.sql'), missingSettings] : [join('seed', '.local.sql'), sql];
writeFileSync(file, `${lines.join('\n')}\n`);
