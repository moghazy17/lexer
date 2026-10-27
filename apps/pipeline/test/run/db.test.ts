import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { Db } from '../../src/store/db.js';

describe('Db', () => {
  it('inserts wide rows in parameter-limited batches', async () => {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS db_batch_rows (a INTEGER, b INTEGER, c INTEGER, d INTEGER, e INTEGER, f INTEGER, g INTEGER, h INTEGER, i INTEGER, j INTEGER)').run();
    await env.DB.prepare('DELETE FROM db_batch_rows').run();
    const rows = Array.from({ length: 250 }, (_, index) => Array.from({ length: 10 }, () => index));

    await new Db(env.DB).insertMany('db_batch_rows', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], rows, 'DO NOTHING');

    await expect(env.DB.prepare('SELECT COUNT(*) AS count FROM db_batch_rows').first<{ count: number }>()).resolves.toEqual({ count: 250 });
  });
});
