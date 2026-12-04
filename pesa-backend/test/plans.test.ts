import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startTestApp } from "./helpers.js";

let t: Awaited<ReturnType<typeof startTestApp>>;
let ann = "";
let bob = "";

before(async () => {
  t = await startTestApp();
  ann = await t.newUser("ann@example.com");
  bob = await t.newUser("bob@example.com");
});
after(() => t.close());

const put = (token: string, availableAmount: unknown, savingsAmount: unknown) =>
  t.api("PUT", "/plans/current", { availableAmount, savingsAmount }, token);

describe("monthly plan", () => {
  it("needs a signed-in user", async () => {
    assert.equal((await t.api("GET", "/plans/current")).status, 401);
    assert.equal((await t.api("PUT", "/plans/current", { availableAmount: 1, savingsAmount: 1 })).status, 401);
  });

  it("is empty until the user sets it up", async () => {
    const r = await t.api("GET", "/plans/current", undefined, ann);
    assert.equal(r.status, 200);
    assert.equal(r.body.plan, null);
  });

  it("creates this month's plan as unpaid", async () => {
    const r = await put(ann, 300000, 30000);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.plan, { month: "2026-11", availableAmount: 300000, savingsAmount: 30000, savingsStatus: "unpaid" });
    const g = await t.api("GET", "/plans/current", undefined, ann);
    assert.equal(g.body.plan.availableAmount, 300000);
  });

  it("refuses savings bigger than the amount available", async () => {
    const r = await put(ann, 100000, 150000);
    assert.equal(r.status, 422);
    assert.equal(r.body.error.code, "SAVINGS_EXCEEDS_AVAILABLE");
  });

  it("accepts whole RWF only", async () => {
    for (const bad of [[1000.5, 100], [1000, 0], [-5, 1], ["1000", 100], [1000, null]]) {
      const r = await put(ann, bad[0], bad[1]);
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.body.error.code, "invalid_input");
    }
  });

  it("each user only sees their own plan", async () => {
    const r = await t.api("GET", "/plans/current", undefined, bob);
    assert.equal(r.body.plan, null);
    await put(bob, 50000, 5000);
    const a = await t.api("GET", "/plans/current", undefined, ann);
    assert.equal(a.body.plan.availableAmount, 300000);
  });
});

describe("paying the savings", () => {
  it("cannot be confirmed before the payment was opened", async () => {
    await put(ann, 300000, 30000);
    const r = await t.api("POST", "/plans/current/savings/paid", {}, ann);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, "savings_not_pending");
  });

  it("goes unpaid -> awaiting -> paid", async () => {
    const a = await t.api("POST", "/plans/current/savings/awaiting", {}, ann);
    assert.equal(a.body.plan.savingsStatus, "awaiting_payment");
    const p = await t.api("POST", "/plans/current/savings/paid", {}, ann);
    assert.equal(p.body.plan.savingsStatus, "paid");
    const g = await t.api("GET", "/plans/current", undefined, ann);
    assert.equal(g.body.plan.savingsStatus, "paid");
  });

  it("sending the same numbers again keeps it paid", async () => {
    const r = await put(ann, 300000, 30000);
    assert.equal(r.body.plan.savingsStatus, "paid");
  });

  it("changing the numbers means paying again", async () => {
    const r = await put(ann, 300000, 40000);
    assert.equal(r.body.plan.savingsStatus, "unpaid");
  });

  it("closing the payment pop-up goes back to unpaid", async () => {
    await t.api("POST", "/plans/current/savings/awaiting", {}, ann);
    const c = await t.api("POST", "/plans/current/savings/cancel", {}, ann);
    assert.equal(c.body.plan.savingsStatus, "unpaid");
  });

  it("an already paid plan cannot be reopened for payment", async () => {
    await t.api("POST", "/plans/current/savings/awaiting", {}, ann);
    await t.api("POST", "/plans/current/savings/paid", {}, ann);
    const r = await t.api("POST", "/plans/current/savings/awaiting", {}, ann);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, "already_paid");
  });

  it("payment steps need a plan first", async () => {
    const carl = await t.newUser("carl@example.com");
    const r = await t.api("POST", "/plans/current/savings/awaiting", {}, carl);
    assert.equal(r.status, 404);
    assert.equal(r.body.error.code, "no_plan");
  });
});

describe("which month is it", () => {
  it("uses the Kigali clock, and a new month starts a fresh plan", async () => {
    // 23:30 UTC on 30 Nov is already 01:30 on 1 Dec in Kigali
    t.setNow("2026-11-30T23:30:00Z");
    const r = await t.api("GET", "/plans/current", undefined, ann);
    assert.equal(r.body.plan, null);
    const p = await put(ann, 200000, 20000);
    assert.equal(p.body.plan.month, "2026-12");
  });
});

describe("when fake payments are off (production)", () => {
  it("the app cannot confirm a payment by itself", async () => {
    const prod = await startTestApp({ ALLOW_FAKE_PAYMENTS: "false" });
    try {
      const token = await prod.newUser("dee@example.com");
      await prod.api("PUT", "/plans/current", { availableAmount: 1000, savingsAmount: 100 }, token);
      await prod.api("POST", "/plans/current/savings/awaiting", {}, token);
      const r = await prod.api("POST", "/plans/current/savings/paid", {}, token);
      assert.equal(r.status, 403);
      assert.equal(r.body.error.code, "payment_not_allowed");
    } finally {
      prod.close();
    }
  });
});
