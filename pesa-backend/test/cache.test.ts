import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { after, before, describe, it } from "node:test";
import { memoryCache, redisCache, safe, type Cache } from "../src/cache.js";
import { startTestApp } from "./helpers.js";

// A cache that counts what happens to it, so the tests can see hits, misses and deletes
function spy(inner: Cache) {
  const c = { hits: 0, sets: 0, dels: 0 };
  const cache: Cache = {
    async get<T>(k: string) { const v = await inner.get<T>(k); if (v !== undefined) c.hits++; return v; },
    async set(k, v, t) { c.sets++; await inner.set(k, v, t); },
    async del(...k) { c.dels++; await inner.del(...k); },
    close: () => inner.close(),
  };
  return { cache, counts: c };
}

describe("memoryCache", () => {
  it("remembers a value, including null, until it expires", async () => {
    let t = 1_000;
    const c = memoryCache(() => t);
    assert.equal(await c.get("a"), undefined);
    await c.set("a", { x: 1 }, 60);
    await c.set("none", null, 60);
    assert.deepEqual(await c.get("a"), { x: 1 });
    assert.equal(await c.get("none"), null); // "cached null" is different from "not cached"
    t += 61_000;
    assert.equal(await c.get("a"), undefined);
  });
  it("deletes keys", async () => {
    const c = memoryCache();
    await c.set("a", 1, 60);
    await c.del("a", "missing");
    assert.equal(await c.get("a"), undefined);
  });
});

describe("a broken cache never breaks the API", () => {
  it("answers from the database when the cache throws", async () => {
    const broken: Cache = {
      get: async () => { throw new Error("down"); },
      set: async () => { throw new Error("down"); },
      del: async () => { throw new Error("down"); },
      close: async () => {},
    };
    const t = await startTestApp({}, broken);
    try {
      const token = await t.newUser("a@example.com");
      const r = await t.api("GET", "/plans/current", undefined, token);
      assert.equal(r.status, 200);
      assert.equal(r.body.plan, null);
      assert.equal((await t.api("PUT", "/plans/current", { availableAmount: 1000, savingsAmount: 100 }, token)).status, 200);
      assert.equal((await t.api("GET", "/plans/current", undefined, token)).body.plan.availableAmount, 1000);
    } finally { t.close(); }
  });
});

describe("routes use the cache and clear it on every write", () => {
  const s = spy(memoryCache());
  let t: Awaited<ReturnType<typeof startTestApp>>;
  let ann = "";
  let bob = "";
  before(async () => {
    t = await startTestApp({}, s.cache);
    ann = await t.newUser("ann@example.com");
    bob = await t.newUser("bob@example.com");
  });
  after(() => t.close());

  it("second read of the plan is served from the cache", async () => {
    await t.api("GET", "/plans/current", undefined, ann);
    const before = { ...s.counts };
    const r = await t.api("GET", "/plans/current", undefined, ann);
    assert.equal(r.body.plan, null);
    assert.equal(s.counts.hits, before.hits + 1);
    assert.equal(s.counts.sets, before.sets); // no new database read
  });

  it("a plan change shows up at once (the old answer was deleted)", async () => {
    await t.api("PUT", "/plans/current", { availableAmount: 300000, savingsAmount: 30000 }, ann);
    assert.equal((await t.api("GET", "/plans/current", undefined, ann)).body.plan.savingsStatus, "unpaid");
    await t.api("POST", "/plans/current/savings/awaiting", {}, ann);
    assert.equal((await t.api("GET", "/plans/current", undefined, ann)).body.plan.savingsStatus, "awaiting_payment");
    await t.api("POST", "/plans/current/savings/paid", {}, ann);
    assert.equal((await t.api("GET", "/plans/current", undefined, ann)).body.plan.savingsStatus, "paid");
  });

  it("budgets and expenses are never stale after saving", async () => {
    assert.deepEqual((await t.api("GET", "/budgets/current", undefined, ann)).body.budgets, []);
    await t.api("PUT", "/budgets/current", { budgets: [{ categoryId: "food", limitAmount: 5000 }] }, ann);
    assert.equal((await t.api("GET", "/budgets/current", undefined, ann)).body.budgets.length, 1);

    assert.deepEqual((await t.api("GET", "/expenses/current", undefined, ann)).body.expenses, []);
    const e = await t.api("POST", "/expenses", { categoryId: "food", amount: 100, spentOn: "2026-11-10" }, ann);
    let list = (await t.api("GET", "/expenses/current", undefined, ann)).body.expenses;
    assert.equal(list[0].status, "pending_payment");
    await t.api("POST", `/expenses/${e.body.expense.id}/paid`, {}, ann);
    list = (await t.api("GET", "/expenses/current", undefined, ann)).body.expenses;
    assert.equal(list[0].status, "confirmed");
  });

  it("one user never gets another user's cached data", async () => {
    assert.equal((await t.api("GET", "/plans/current", undefined, bob)).body.plan, null);
    assert.deepEqual((await t.api("GET", "/budgets/current", undefined, bob)).body.budgets, []);
    assert.deepEqual((await t.api("GET", "/expenses/current", undefined, bob)).body.expenses, []);
  });

  it("the money rule still reads the database, not the cache", async () => {
    // bob's plan is cached as "none"; setting a plan must immediately allow/deny correctly
    await t.api("GET", "/plans/current", undefined, bob);
    const r = await t.api("POST", "/expenses", { categoryId: "food", amount: 100, spentOn: "2026-11-10" }, bob);
    assert.equal(r.body.error.code, "SAVINGS_REQUIRED");
  });
});

// ---- Real Redis: starts a throw-away redis-server on a spare port. Skipped when redis-server is not installed. ----
import { Redis } from "ioredis";

const hasRedis = spawnSync("redis-server", ["--version"]).status === 0;
describe("redisCache with a real Redis server", { skip: !hasRedis && "redis-server is not installed" }, () => {
  let proc: ChildProcess;
  const url = "redis://127.0.0.1:6391";
  before(async () => {
    proc = spawn("redis-server", ["--port", "6391", "--save", "", "--appendonly", "no"], { stdio: "ignore" });
    const probe = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => 100 });
    probe.on("error", () => {});
    for (let i = 0; i < 50; i++) { // wait until the server answers (up to ~5 s)
      try { await probe.connect(); await probe.ping(); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    probe.disconnect();
  });
  after(() => { proc.kill(); });

  it("stores, expires and deletes", async () => {
    const c = redisCache(url, "test:");
    try {
      await new Promise((r) => setTimeout(r, 200)); // let the client finish connecting
      await c.set("k", { a: 1 }, 60);
      await c.set("n", null, 60);
      assert.deepEqual(await c.get("k"), { a: 1 });
      assert.equal(await c.get("n"), null);
      await c.set("short", 1, 1);
      await new Promise((r) => setTimeout(r, 1200));
      assert.equal(await c.get("short"), undefined);
      await c.del("k");
      assert.equal(await c.get("k"), undefined);
    } finally { await c.close(); }
  });

  it("the API really uses Redis, and clears it on writes", async () => {
    const c = redisCache(url, "api:");
    const raw = new Redis(url); // a second connection, to look inside Redis
    const t = await startTestApp({}, c);
    try {
      await new Promise((r) => setTimeout(r, 200));
      const token = await t.newUser("r@example.com");
      await t.api("PUT", "/plans/current", { availableAmount: 1000, savingsAmount: 100 }, token);
      await t.api("GET", "/plans/current", undefined, token);
      assert.equal((await raw.keys("api:plan:*")).length, 1, "the plan was stored in Redis");
      await t.api("PUT", "/plans/current", { availableAmount: 2000, savingsAmount: 100 }, token);
      assert.equal((await raw.keys("api:plan:*")).length, 0, "the write deleted it from Redis");
      assert.equal((await t.api("GET", "/plans/current", undefined, token)).body.plan.availableAmount, 2000);
    } finally { t.close(); await c.close(); raw.disconnect(); }
  });

  it("a stopped Redis does not break or slow the API", async () => {
    const c = safe(redisCache("redis://127.0.0.1:6399", "dead:")); // nothing listens here
    const t = await startTestApp({}, c);
    try {
      const token = await t.newUser("d@example.com");
      const started = Date.now();
      const r = await t.api("GET", "/plans/current", undefined, token);
      assert.equal(r.status, 200);
      assert.ok(Date.now() - started < 1500, "answered quickly from the database");
    } finally { t.close(); await c.close(); }
  });
});
