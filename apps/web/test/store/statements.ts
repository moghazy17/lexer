export type CapturedQuery = { sql: string; binds: unknown[] };

export function captureStatements(db: D1Database): {
  db: D1Database;
  queries: CapturedQuery[];
} {
  const queries: CapturedQuery[] = [];
  return {
    queries,
    db: new Proxy(db, {
      get(target, property, receiver) {
        if (property === 'prepare') {
          return (sql: string) => {
            const query = { sql, binds: [] as unknown[] };
            queries.push(query);
            const statement = target.prepare(sql);
            return new Proxy(statement, {
              get(statementTarget, statementProperty, statementReceiver) {
                if (statementProperty === 'bind') {
                  return (...binds: unknown[]) => {
                    query.binds = binds;
                    return statementTarget.bind(...binds);
                  };
                }
                const value = Reflect.get(statementTarget, statementProperty, statementReceiver);
                return typeof value === 'function' ? value.bind(statementTarget) : value;
              },
            });
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  };
}

export async function queryPlan(db: D1Database, query: CapturedQuery): Promise<string> {
  const explained = query.binds.length === 0
    ? db.prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
    : db.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).bind(...query.binds);
  const { results } = await explained.all<{ detail: string }>();
  return results.map(({ detail }) => detail).join('\n');
}
