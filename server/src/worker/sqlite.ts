import { MIGRATIONS, type Db, type Statement } from "../db.ts";

/** The SQLite database that belongs to a Durable Object. */
export function openDb(storage: DurableObjectStorage): Db {
  const { sql, kv } = storage;
  storage.transactionSync(() => {
    const version = kv.get<number>("schema-version") ?? 0;
    for (const migration of MIGRATIONS.slice(version)) sql.exec(migration);
    if (version < MIGRATIONS.length) kv.put("schema-version", MIGRATIONS.length);
  });

  const prepare = <Params extends unknown[], Row>(query: string, pluck = false): Statement<Params, Row> => {
    const all = (...params: Params): Row[] => {
      const rows = sql.exec(query, ...params);
      return (pluck ? Array.from(rows.raw(), ([first]) => first) : rows.toArray()) as Row[];
    };
    return {
      all,
      get: (...params) => all(...params)[0],
      run: (...params) => {
        all(...params);
        return sql
          .exec<{ changes: number; lastInsertRowid: number }>(
            "SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid",
          )
          .one();
      },
      pluck: () => prepare<Params, Row>(query, true),
    };
  };
  return { prepare: (query) => prepare(query), transaction: (work) => () => storage.transactionSync(work) };
}
