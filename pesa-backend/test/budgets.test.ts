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

const putBudgets = (token: string, budgets: unknown) => t.api("PUT", "/budgets/current", { budgets }, token);
const getBudgets = (token: string) => t.api("GET", "/budgets/current", undefined, token);
const putPlan = (token: string, availableAmount: number, savingsAmount: number) =>
  t.api("PUT", "/plans/current", { availableAmount, savingsAmount }, token);
async function payPlan(token: string) {
  await t.api("POST", "/plans/current/savings/awaiting", {}, token);
  await t.api("POST", "/plans/current/savings/paid", {}, token);
}

describe("budgets are locked until the savings are paid (BR2)", () => {
  it("needs a signed-in user", async () => {
    assert.equal((await t.api("GET", "/budgets/current")).status, 401);
    assert.equal((await t.api("PUT", "/budgets/current", { budgets: [] })).status, 401);
  });

  it("starts empty", async () => {
    const r = await getBudgets(ann);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.budgets, []);
  });

  it("is refused when there is no plan", async () => {
    const r = await putBudgets(ann, [{ categoryId: "food", limitAmount: 1000 }]);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, "SAVINGS_REQUIRED");
  });

  it("is refused while the savings are unpaid", async () => {
    await putPlan(ann, 300000, 30000);
    const r = await putBudgets(ann, [{ categoryId: "food", limitAmount: 1000 }]);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, "SAVINGS_REQUIRED");
  });
});

describe("saving budgets", () => {
  before(async () => { await payPlan(ann); });

  it("saves and returns them", async () => {
    const r = await putBudgets(ann, [
      { categoryId: "transport", limitAmount: 50000 },
      { categoryId: "food", limitAmount: 100000 },
    ]);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.budgets, [
      { categoryId: "food", limitAmount: 100000 },
      { categoryId: "transport", limitAmount: 50000 },
    ]);
    const g = await getBudgets(ann);
    assert.equal(g.body.budgets.length, 2);
  });

  it("refuses more than what is left after savings (BR3), but allows exactly that", async () => {
    // 300000 - 30000 = 270000 can be budgeted
    const over = await putBudgets(ann, [{ categoryId: "food", limitAmount: 270001 }]);
    assert.equal(over.status, 422);
    assert.equal(over.body.error.code, "BUDGET_EXCEEDS_AVAILABLE");
    const kept = await getBudgets(ann);
    assert.equal(kept.body.budgets.length, 2); // the refused save changed nothing

    const exact = await putBudgets(ann, [
      { categoryId: "food", limitAmount: 170000 },
      { categoryId: "rent", limitAmount: 100000 },
    ]);
    assert.equal(exact.status, 200);
  });

  it("replaces the whole set, and drops zero amounts", async () => {
    const r = await putBudgets(ann, [
      { categoryId: "food", limitAmount: 20000 },
      { categoryId: "transport", limitAmount: 0 },
    ]);
    assert.deepEqual(r.body.budgets, [{ categoryId: "food", limitAmount: 20000 }]);
    const g = await getBudgets(ann);
    assert.deepEqual(g.body.budgets, [{ categoryId: "food", limitAmount: 20000 }]);
  });

  it("an empty list clears every budget", async () => {
    await putBudgets(ann, [{ categoryId: "food", limitAmount: 20000 }]);
    const r = await putBudgets(ann, []);
    assert.deepEqual(r.body.budgets, []);
  });

  it("rejects duplicates, decimals, negatives and strings", async () => {
    const bad = [
      [{ categoryId: "food", limitAmount: 1 }, { categoryId: "food", limitAmount: 2 }],
      [{ categoryId: "food", limitAmount: 10.5 }],
      [{ categoryId: "food", limitAmount: -1 }],
      [{ categoryId: "food", limitAmount: "1000" }],
      [{ categoryId: "", limitAmount: 1000 }],
    ];
    for (const b of bad) {
      const r = await putBudgets(ann, b);
      assert.equal(r.status, 400, JSON.stringify(b));
      assert.equal(r.body.error.code, "invalid_input");
    }
    assert.equal((await t.api("PUT", "/budgets/current", { nope: 1 }, ann)).status, 400);
  });

  it("each user only sees their own budgets", async () => {
    await putBudgets(ann, [{ categoryId: "food", limitAmount: 20000 }]);
    assert.deepEqual((await getBudgets(bob)).body.budgets, []);
  });
});

describe("changing the plan with budgets in place (BR3)", () => {
  it("refuses numbers that leave less than the budgets total", async () => {
    await putBudgets(ann, [{ categoryId: "food", limitAmount: 100000 }]);
    const r = await putPlan(ann, 300000, 250000); // only 50000 left to spend
    assert.equal(r.status, 422);
    assert.equal(r.body.error.code, "BUDGET_EXCEEDS_AVAILABLE");
    const g = await t.api("GET", "/plans/current", undefined, ann);
    assert.equal(g.body.plan.savingsAmount, 30000); // plan unchanged
  });

  it("allows numbers that still fit, and savings must be paid again", async () => {
    const r = await putPlan(ann, 300000, 100000); // 200000 left, budgets use 100000
    assert.equal(r.status, 200);
    assert.equal(r.body.plan.savingsStatus, "unpaid");
    // budgets stay, but cannot be edited until the savings are paid again
    assert.equal((await getBudgets(ann)).body.budgets.length, 1);
    const locked = await putBudgets(ann, [{ categoryId: "food", limitAmount: 90000 }]);
    assert.equal(locked.status, 409);
  });
});

describe("a new month", () => {
  it("starts with no budgets", async () => {
    t.setNow("2026-12-02T08:00:00Z");
    assert.deepEqual((await getBudgets(ann)).body.budgets, []);
  });
});
