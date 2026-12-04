import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { checkMomoSms, parseMomoSms, phoneKey } from "../src/momoSms.js";
import { startTestApp } from "./helpers.js";

// A made-up message in the general shape of a MoMo confirmation. The real wording may differ; see src/momoSms.ts.
const sms = (amount: string, phone: string, txn: string) =>
  `TxId: ${txn}. Your payment of ${amount} RWF to JOHN DOE ${phone} has been completed. Fee 0 RWF. Your new balance: 50,000 RWF. Financial Transaction Id: ${txn}.`;

describe("reading the SMS", () => {
  it("normalizes phone numbers", () => {
    for (const p of ["0788123456", "+250788123456", "250788123456", "788123456", "0788 123 456"]) {
      assert.equal(phoneKey(p), "788123456", p);
    }
    assert.equal(phoneKey("12345"), null);
    assert.equal(phoneKey("0188123456"), null);
  });
  it("finds amounts, numbers and the transaction id", () => {
    const p = parseMomoSms(sms("30,000", "250788123456", "98765432"));
    assert.ok(p.amounts.includes(30000) && p.amounts.includes(50000));
    assert.deepEqual(p.phones, ["788123456"]);
    assert.equal(p.txnId, "98765432");
  });
  it("accepts several amount styles", () => {
    for (const a of ["30000", "30,000", "30 000", "30000.00"]) {
      assert.ok(parseMomoSms(sms(a, "0788123456", "11111111")).amounts.includes(30000), a);
    }
  });
  it("explains what does not match", () => {
    const ok = { amount: 30000, phone: "0788123456" };
    const o = { checkRecipient: true };
    assert.equal(checkMomoSms(sms("30,000", "0788123456", "55555555"), ok, o), "55555555");
    assert.throws(() => checkMomoSms(sms("20,000", "0788123456", "55555555"), ok, o), { code: "PAYMENT_AMOUNT_MISMATCH" });
    assert.throws(() => checkMomoSms(sms("30,000", "0722000111", "55555555"), ok, o), { code: "PAYMENT_RECIPIENT_MISMATCH" });
    assert.throws(() => checkMomoSms("You paid 30,000 RWF to 0788123456", ok, o), { code: "PAYMENT_TXN_MISSING" });
  });
});

describe("POST /payments/confirm (live mode: proof required)", () => {
  let t: Awaited<ReturnType<typeof startTestApp>>;
  let ann = "";
  let bob = "";
  const PHONE = "0788123456";
  const confirm = (token: string, body: unknown) => t.api("POST", "/payments/confirm", body, token);

  before(async () => {
    t = await startTestApp({ ALLOW_FAKE_PAYMENTS: "false" });
    ann = await t.newUser("ann@example.com");
    bob = await t.newUser("bob@example.com");
    for (const tok of [ann, bob]) {
      await t.api("PUT", "/plans/current", { availableAmount: 300000, savingsAmount: 30000 }, tok);
      await t.api("POST", "/plans/current/savings/awaiting", {}, tok);
    }
  });
  after(() => t.close());

  it("needs sign-in", async () => {
    assert.equal((await t.api("POST", "/payments/confirm", { purpose: "savings", phone: PHONE })).status, 401);
  });

  it("the old 'trust the app' endpoint is closed", async () => {
    assert.equal((await t.api("POST", "/plans/current/savings/paid", {}, ann)).status, 403);
  });

  it("refuses a payment without proof", async () => {
    const r = await confirm(ann, { purpose: "savings", phone: PHONE });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, "PAYMENT_PROOF_REQUIRED");
  });

  it("refuses wrong amount and wrong number, and changes nothing", async () => {
    let r = await confirm(ann, { purpose: "savings", phone: PHONE, smsText: sms("10,000", PHONE, "10000001") });
    assert.equal(r.body.error.code, "PAYMENT_AMOUNT_MISMATCH");
    r = await confirm(ann, { purpose: "savings", phone: PHONE, smsText: sms("30,000", "0722000111", "10000002") });
    assert.equal(r.body.error.code, "PAYMENT_RECIPIENT_MISMATCH");
    assert.equal((await t.api("GET", "/plans/current", undefined, ann)).body.plan.savingsStatus, "awaiting_payment");
  });

  it("confirms the savings with a matching SMS (amount comes from the server)", async () => {
    const r = await confirm(ann, { purpose: "savings", phone: PHONE, smsText: sms("30,000", "250788123456", "20000001") });
    assert.equal(r.status, 200);
    assert.equal(r.body.plan.savingsStatus, "paid");
    assert.equal((await t.api("GET", "/plans/current", undefined, ann)).body.plan.savingsStatus, "paid");
  });

  it("the same SMS cannot pay twice, not even for another user", async () => {
    const r = await confirm(bob, { purpose: "savings", phone: PHONE, smsText: sms("30,000", PHONE, "20000001") });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, "PAYMENT_ALREADY_USED");
    assert.equal((await t.api("GET", "/plans/current", undefined, bob)).body.plan.savingsStatus, "awaiting_payment");
  });

  it("confirms an expense, only your own, only once", async () => {
    await t.api("PUT", "/budgets/current", { budgets: [{ categoryId: "food", limitAmount: 50000 }] }, ann);
    const e = (await t.api("POST", "/expenses", { categoryId: "food", amount: 4500, spentOn: "2026-11-10" }, ann)).body.expense;

    assert.equal((await confirm(bob, { purpose: "expense", expenseId: e.id, phone: PHONE, smsText: sms("4,500", PHONE, "30000001") })).status, 404);
    assert.equal((await confirm(ann, { purpose: "expense", expenseId: e.id, phone: PHONE, smsText: sms("4,000", PHONE, "30000001") })).body.error.code, "PAYMENT_AMOUNT_MISMATCH");

    const ok = await confirm(ann, { purpose: "expense", expenseId: e.id, phone: PHONE, smsText: sms("4,500", PHONE, "30000002") });
    assert.equal(ok.body.expense.status, "confirmed");
    const list = (await t.api("GET", "/expenses/current", undefined, ann)).body.expenses;
    assert.equal(list.find((x: any) => x.id === e.id).status, "confirmed");

    // asking again is harmless; it does not need a second SMS
    assert.equal((await confirm(ann, { purpose: "expense", expenseId: e.id, phone: PHONE })).status, 200);
  });

  it("validates the request", async () => {
    assert.equal((await confirm(ann, { purpose: "other", phone: PHONE })).status, 400);
    assert.equal((await confirm(ann, { purpose: "savings", phone: "123" })).status, 400);
    assert.equal((await confirm(ann, { purpose: "expense", phone: PHONE })).status, 400);
  });
});

describe("POST /payments/confirm (development mode)", () => {
  it("accepts a payment without an SMS so you can test without MTN", async () => {
    const t = await startTestApp(); // ALLOW_FAKE_PAYMENTS defaults to on outside production
    try {
      const tok = await t.newUser("dev@example.com");
      await t.api("PUT", "/plans/current", { availableAmount: 100000, savingsAmount: 10000 }, tok);
      await t.api("POST", "/plans/current/savings/awaiting", {}, tok);
      const r = await t.api("POST", "/payments/confirm", { purpose: "savings", phone: "0788123456" }, tok);
      assert.equal(r.body.plan.savingsStatus, "paid");
    } finally { t.close(); }
  });
});
