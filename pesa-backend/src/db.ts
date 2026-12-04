// The only thing the app needs from a database: run a query. Lets tests plug in an in-memory Postgres.
export interface Queryable {
  query<T = any>(text: string, params?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }>;
}

// A real connection pool can also lend one connection, which is what a transaction needs
export interface Db extends Queryable {
  connect?: () => Promise<Queryable & { release: () => void }>;
}

// Run several queries as one unit: either all of them are saved, or none (if anything throws).
export async function withTransaction<T>(db: Db, fn: (tx: Queryable) => Promise<T>): Promise<T> {
  if (!db.connect) return fn(db);
  const client = await db.connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
