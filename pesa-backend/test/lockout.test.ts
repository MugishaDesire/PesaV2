import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startTestApp } from "./helpers.js";

let t: Awaited<ReturnType<typeof startTestApp>>;
before(async () => { t = await startTestApp(); });
after(() => t.close());

const login = (email: string, password: string) => t.api("POST", "/auth/login", { email, password });

describe("login lockout (3 wrong passwords)", () => {
  it("answers the first two wrong passwords normally and locks on the third wrong password", async () => {
    await t.newUser("lock1@example.com");
    const a = await login("lock1@example.com", "wrong-one");
    assert.equal(a.status, 401);
    assert.equal(a.body.error.message, "Wrong email or password"); // same words as an unknown email
    const b = await login("lock1@example.com", "wrong-two");
    assert.equal(b.status, 401);
    const c = await login("lock1@example.com", "wrong-three");
    assert.equal(c.status, 429);
    assert.equal(c.body.error.code, "account_locked");
    assert.equal(c.body.error.retryAfterSeconds, 15 * 60);
  });

  it("refuses even the right password while locked, and sends no code", async () => {
    const n = t.sent.length;
    const r = await login("lock1@example.com", "secret123");
    assert.equal(r.status, 429);
    assert.equal(r.body.error.code, "account_locked");
    assert.equal(t.sent.length, n);
  });

  it("unlocks after 15 minutes and gives three fresh tries", async () => {
    t.advance(15 * 60 * 1000 + 1000);
    const bad = await login("lock1@example.com", "wrong-again");
    assert.equal(bad.status, 401); // not locked any more
    assert.equal((await login("lock1@example.com", "secret123")).status, 200);
  });

  it("a right password clears the earlier mistakes", async () => {
    await t.newUser("lock2@example.com");
    await login("lock2@example.com", "nope-1");
    await login("lock2@example.com", "nope-2");
    assert.equal((await login("lock2@example.com", "secret123")).status, 200);
    t.advance(60 * 1000);
    // counting started again from zero: two more mistakes are still not a lock
    assert.equal((await login("lock2@example.com", "nope-3")).status, 401);
    assert.equal((await login("lock2@example.com", "nope-4")).status, 401);
    assert.equal((await login("lock2@example.com", "nope-5")).status, 429);
  });

  it("an unknown email is never locked and gets the plain message", async () => {
    for (let i = 0; i < 5; i++) {
      const r = await login("ghost@example.com", "whatever1");
      assert.equal(r.status, 401);
      assert.equal(r.body.error.message, "Wrong email or password");
    }
  });

  it("resetting the password unlocks the account", async () => {
    await t.newUser("lock3@example.com");
    for (let i = 0; i < 3; i++) await login("lock3@example.com", "bad-" + i);
    assert.equal((await login("lock3@example.com", "secret123")).status, 429);
    t.advance(60 * 1000);
    await t.api("POST", "/auth/password/forgot", { email: "lock3@example.com" });
    const code = t.sent[t.sent.length - 1].code;
    const v = await t.api("POST", "/auth/password/verify", { email: "lock3@example.com", code });
    assert.equal((await t.api("POST", "/auth/password/reset", { resetToken: v.body.resetToken, newPassword: "brandnew123" })).status, 200);
    assert.equal((await login("lock3@example.com", "brandnew123")).status, 200);
  });
});
