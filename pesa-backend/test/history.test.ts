import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startTestApp } from "./helpers.js";

let t: Awaited<ReturnType<typeof startTestApp>>;
let ann = "";
let bob = "";

before(async () => {
  t = await startTestApp(); // the fake clock starts on 2026-11-20
  ann = await t.newUser("ann@example.com");
  bob = await t.newUser("bob@example.com");

  // Ann has a complete November
  await t.api("PUT", "/plans/current", { availableAmount: 300000, savingsAmount: 30000 }, ann);
  await t.api("POST", "/plans/current/savings/awaiting", {}, ann);
  await t.api("POST", "/plans/current/savings/paid", {}, ann);
  await t.api("PUT", "/budgets/current", { budgets: [{ categoryId: "food", limitAmount: 50000 }, { categoryId: "rent", limitAmount: 100000 }] }, ann);
  const e1 = (await t.api("POST", "/expenses", { categoryId: "food", amount: 5000, spentOn: "2026-11-10" }, ann)).body.expense;
  await t.api("POST", `/expenses/${e1.id}/paid`, {}, ann);
  await t.api("POST", "/expenses", { categoryId: "food", amount: 700, spentOn: "2026-11-12" }, ann); // left pending

  // ...then December starts
  t.setNow("2026-12-01T08:00:00Z");
  ann = await t.signIn("ann@example.com");
  bob = await t.signIn("bob@example.com");
});
after(() => t.close());

describe("months and reports", () => {
  it("needs a signed-in user", async () => {
    assert.equal((await t.api("GET", "/history")).status, 401);
    assert.equal((await t.api("GET", "/history/2026-11")).status, 401);
  });

  it("lists the months that have data, newest first, always with this month", async () => {
    assert.deepEqual((await t.api("GET", "/history", undefined, ann)).body.months, ["2026-12", "2026-11"]);
    assert.deepEqual((await t.api("GET", "/history", undefined, bob)).body.months, ["2026-12"]);
  });

  it("November still has all its data", async () => {
    const r = (await t.api("GET", "/history/2026-11", undefined, ann)).body;
    assert.equal(r.isCurrent, false);
    assert.equal(r.plan.savingsStatus, "paid");
    assert.equal(r.plan.availableAmount, 300000);
    assert.equal(r.budgets.length, 2);
    assert.equal(r.expenses.length, 2);
    assert.deepEqual(r.expenses.map((e: any) => e.status).sort(), ["confirmed", "pending_payment"]);
  });

  it("December is empty and current", async () => {
    const r = (await t.api("GET", "/history/2026-12", undefined, ann)).body;
    assert.equal(r.isCurrent, true);
    assert.equal(r.plan, null);
    assert.deepEqual(r.budgets, []);
    assert.deepEqual(r.expenses, []);
    assert.equal((await t.api("GET", "/plans/current", undefined, ann)).body.plan, null);
  });

  it("a month with no data is empty, and nobody sees another user's months", async () => {
    assert.equal((await t.api("GET", "/history/2026-05", undefined, ann)).body.plan, null);
    const b = (await t.api("GET", "/history/2026-11", undefined, bob)).body;
    assert.equal(b.plan, null);
    assert.equal(b.expenses.length, 0);
  });

  it("rejects a bad or future month", async () => {
    assert.equal((await t.api("GET", "/history/11-2026", undefined, ann)).status, 400);
    assert.equal((await t.api("GET", "/history/2026-13", undefined, ann)).status, 400);
    const f = await t.api("GET", "/history/2027-01", undefined, ann);
    assert.equal(f.status, 400);
    assert.equal(f.body.error.code, "future_month");
  });
});

describe("start this month like last month", () => {
  it("offers the previous month", async () => {
    const p = (await t.api("GET", "/plans/previous", undefined, ann)).body.previous;
    assert.deepEqual(p, { month: "2026-11", availableAmount: 300000, savingsAmount: 30000, budgetCount: 2 });
    assert.equal((await t.api("GET", "/plans/previous", undefined, bob)).body.previous, null);
  });

  it("has nothing to copy for a user with no earlier month", async () => {
    const r = await t.api("POST", "/plans/current/carry-forward", {}, bob);
    assert.equal(r.status, 404);
    assert.equal(r.body.error.code, "no_previous_plan");
  });

  it("copies the numbers and budgets, savings start unpaid", async () => {
    const r = await t.api("POST", "/plans/current/carry-forward", {}, ann);
    assert.equal(r.status, 201);
    assert.equal(r.body.plan.month, "2026-12");
    assert.equal(r.body.plan.availableAmount, 300000);
    assert.equal(r.body.plan.savingsStatus, "unpaid");
    assert.equal(r.body.budgets.length, 2);
    assert.equal((await t.api("GET", "/budgets/current", undefined, ann)).body.budgets.length, 2);
    assert.equal((await t.api("GET", "/plans/current", undefined, ann)).body.plan.savingsStatus, "unpaid");
  });

  it("expenses stay locked until this month's savings are paid, and November is untouched", async () => {
    const e = await t.api("POST", "/expenses", { categoryId: "food", amount: 100, spentOn: "2026-12-02" }, ann);
    assert.equal(e.body.error.code, "SAVINGS_REQUIRED");
    const nov = (await t.api("GET", "/history/2026-11", undefined, ann)).body;
    assert.equal(nov.plan.savingsStatus, "paid");
    assert.equal(nov.expenses.length, 2);
    assert.equal((await t.api("GET", "/expenses/current", undefined, ann)).body.expenses.length, 0);
  });

  it("cannot copy twice", async () => {
    const r = await t.api("POST", "/plans/current/carry-forward", {}, ann);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, "plan_exists");
  });
});
