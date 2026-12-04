import { Redis } from "ioredis";

export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  del(...keys: string[]): Promise<void>;
  close(): Promise<void>;
}

// Values are wrapped as { v: ... } so that a stored null (e.g. "no plan yet") is not mistaken for "not cached".

export function memoryCache(now: () => number = Date.now): Cache {
  const store = new Map<string, { json: string; expiresAt: number }>();
  return {
    async get<T>(key: string) {
      const e = store.get(key);
      if (!e) return undefined;
      if (e.expiresAt <= now()) {
        store.delete(key);
        return undefined;
      }
      return (JSON.parse(e.json) as { v: T }).v;
    },
    async set(key, value, ttlSeconds) {
      store.set(key, { json: JSON.stringify({ v: value }), expiresAt: now() + ttlSeconds * 1000 });
    },
    async del(...keys) {
      for (const k of keys) store.delete(k);
    },
    async close() {
      store.clear();
    },
  };
}

export function redisCache(url: string, prefix = "pesa:"): Cache {
  const client = new Redis(url, {
    keyPrefix: prefix,
    maxRetriesPerRequest: 1, // do not queue requests for long while Redis is down
    commandTimeout: 300, // a slow Redis must not slow the API: give up after 300 ms and use the database
    enableOfflineQueue: false,
    retryStrategy: (times) => Math.min(times * 200, 3000), // keep trying to reconnect in the background
  });
  client.on("error", (e: Error) => console.warn("Redis:", e.message)); // without this handler Node would crash
  return {
    async get<T>(key: string) {
      const json = await client.get(key);
      return json === null ? undefined : (JSON.parse(json) as { v: T }).v;
    },
    async set(key, value, ttlSeconds) {
      await client.set(key, JSON.stringify({ v: value }), "EX", ttlSeconds);
    },
    async del(...keys) {
      if (keys.length) await client.del(...keys);
    },
    async close() {
      await client.quit().catch(() => client.disconnect());
    },
  };
}

// Wraps a cache so that ANY error is swallowed: a miss on read, a no-op on write.
export function safe(inner: Cache): Cache {
  const warn = (what: string, e: unknown) => console.warn(`Cache ${what} failed:`, (e as Error).message);
  return {
    async get<T>(key: string) {
      try { return await inner.get<T>(key); } catch (e) { warn("read", e); return undefined; }
    },
    async set(key, value, ttl) {
      try { await inner.set(key, value, ttl); } catch (e) { warn("write", e); }
    },
    async del(...keys) {
      try { await inner.del(...keys); } catch (e) { warn("delete", e); }
    },
    close: () => inner.close().catch(() => undefined),
  };
}

export const CACHE_TTL_SECONDS = 60;

// One place that decides every key, so a read and its invalidation can never drift apart
export const keys = {
  plan: (userId: string, month: string) => `plan:${userId}:${month}`,
  budgets: (userId: string, month: string) => `budgets:${userId}:${month}`,
  expenses: (userId: string, month: string) => `expenses:${userId}:${month}`,
};

// "Read through": answer from the cache, or run the query once and remember its result
export async function cached<T>(cache: Cache, key: string, load: () => Promise<T>): Promise<T> {
  const hit = await cache.get<T>(key);
  if (hit !== undefined) return hit;
  const value = await load();
  await cache.set(key, value, CACHE_TTL_SECONDS);
  return value;
}
