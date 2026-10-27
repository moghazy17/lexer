const maxParameters = 100;
const maxBytes = 100 * 1024;
const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;

function checkedIdentifier(name: string): string {
  if (!identifier.test(name)) throw new Error(`invalid SQL identifier: ${name}`);
  return name;
}

function statement(table: string, columns: readonly string[], rows: readonly (readonly unknown[])[], onConflict: string): string {
  const placeholders = `(${columns.map(() => '?').join(', ')})`;
  return `INSERT INTO ${checkedIdentifier(table)} (${columns.map(checkedIdentifier).join(', ')}) VALUES ${rows.map(() => placeholders).join(', ')} ON CONFLICT ${onConflict}`;
}

function byteLength(rows: readonly (readonly unknown[])[]): number {
  return new TextEncoder().encode(JSON.stringify(rows)).byteLength;
}

export class Db {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  async insertMany(table: string, columns: readonly string[], rows: readonly (readonly unknown[])[], onConflict: string): Promise<void> {
    if (columns.length === 0 || columns.length > maxParameters) throw new Error('invalid columns');
    const statements: D1PreparedStatement[] = [];
    let chunk: (readonly unknown[])[] = [];
    for (const row of rows) {
      if (row.length !== columns.length) throw new Error('row does not match columns');
      if (byteLength([row]) > maxBytes) throw new Error('row exceeds statement size');
      const next = [...chunk, row];
      if (chunk.length > 0 && (next.length * columns.length > maxParameters || byteLength(next) > maxBytes)) {
        statements.push(this.#db.prepare(statement(table, columns, chunk, onConflict)).bind(...chunk.flat()));
        chunk = [row];
      } else {
        chunk = next;
      }
    }
    if (chunk.length > 0) statements.push(this.#db.prepare(statement(table, columns, chunk, onConflict)).bind(...chunk.flat()));
    await this.runBatch(statements);
  }

  async runBatch(statements: readonly D1PreparedStatement[]): Promise<void> {
    if (statements.length > 0) await this.#db.batch([...statements]);
  }
}
