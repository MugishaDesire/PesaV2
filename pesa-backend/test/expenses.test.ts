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

const add = (token: string, body: unknown) => t.api("POST", "/expenses", body, token);
const list = (token: string) => t.api("GET", "/expenses/current", undefined, token);
const act = (token: string, id: string, what: string) => t.api("POST", `/expenses/${id}/${what}`, {}, token);
const good = { categoryId: "food", amount: 5000, spentOn: "2026-11-10" };

describe("expenses", () => {
  it("needs a signed-in user", async () => {
    assert.equal((await t.api("GET", "/expenses/current")).status, 401);
    assert.equal((await t.api("POST", "/expenses", good)).status, 401);
  });

  it("is locked until the savings are paid (BR2)", async () => {
    let r = await add(ann, good);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, "SAVINGS_REQUIRED");
    await t.api("PUT", "/plans/current", { availableAmount: 300000, savingsAmount: 30000 }, ann);
    r = await add(ann, good);
    assert.equal(r.status, 409); // plan exists but is still unpaid
    await t.api("POST", "/plans/current/savings/awaiting", {}, ann);
    await t.api("POST", "/plans/current/savings/paid", {}, ann);
  });

  it("saves a new expense as pending, then confirms it (BR5)", async () => {
    const r = await add(ann, { ...good, customName: "Haircut" });
    assert.equal(r.status, 201);
    assert.equal(r.body.expense.status, "pending_payment");
    assert.equal(r.body.expense.customName, "Haircut");
    assert.equal(r.body.expense.spentOn, "2026-11-10");
    const id = r.body.expense.id;
    const p = await act(ann, id, "paid");
    assert.equal(p.body.expense.status, "confirmed");
    assert.equal((await act(ann, id, "paid")).status, 200); // repeating is harmless
    assert.equal((await act(ann, id, "cancel")).status, 409); // a paid expense cannot be cancelled
  });

  it("cancels and expires pending expenses", async () => {
    const a = (await add(ann, good)).body.expense.id;
    assert.equal((await act(ann, a, "cancel")).body.expense.status, "cancelled");
    const b = (await add(ann, good)).body.expense.id;
    assert.equal((await act(ann, b, "expire")).body.expense.status, "expired");
    assert.equal((await act(ann, b, "paid")).status, 409);
  });

  it("lists only my expenses", async () => {
    const mine = (await list(ann)).body.expenses;
    assert.equal(mine.length, 3);
    assert.deepEqual((await list(bob)).body.expenses, []);
    assert.equal((await act(bob, mine[0].id, "paid")).status, 404);
  });

  it("validates the input", async () => {
    for (const bad of [
      { ...good, amount: 0 },
      { ...good, amount: 12.5 },
      { ...good, spentOn: "10/11/2026" },
      { ...good, spentOn: "2026-02-31" },
      { ...good, categoryId: "" },
      { amount: 100, spentOn: "2026-11-10" },
    ]) {
      assert.equal((await add(ann, bad)).status, 400, JSON.stringify(bad));
    }
  });
});
