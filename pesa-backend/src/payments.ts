// Payments: the ONE place where "I paid" becomes true.
//   POST /payments/confirm  { purpose: "savings" | "expense", expenseId?, phone, smsText? }
// The server decides the amount itself (from the plan or the expense), then checks the MoMo confirmation SMS:
// right amount, right number, a transaction id nobody used before. Only then is the savings marked paid or
// the expense confirmed. In development (ALLOW_FAKE_PAYMENTS=true) an empty smsText is accepted so you can test without an SMS.
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { keys, type Cache } from "./cache.js";
import type { Config } from "./config.js";
import { withTransaction, type Db } from "./db.js";
import { AppError } from "./errors.js";
import { checkMomoSms, phoneKey } from "./momoSms.js";
import { requireAuth, userIdOf } from "./routes.js";
import { monthKeyIn } from "./time.js";

const body = z.object({
  purpose: z.enum(["savings", "expense"]),
  expenseId: z.string().min(1).max(64).optional(),
  phone: z.string().min(1).max(20),
  smsText: z.string().max(1000).optional(),
});

export function paymentsRouter(db: Db, cfg: Config, clock: () => Date, cache: Cache): Router {
  const r = Router();
  r.use(requireAuth(cfg));
  const month = () => monthKeyIn(clock(), cfg.timezone);

  r.post("/confirm", async (req, res) => {
    const b = body.parse(req.body);
    const userId = userIdOf(req);
    if (!phoneKey(b.phone)) throw new AppError(400, "Enter a valid phone number, like 0788123456", "invalid_input");

    // 1. What is being paid, and how much? (always from the database, never from the app)
    let targetId: string;
    let amount: number;
    if (b.purpose === "savings") {
      const { rows } = await db.query<{ id: string; savings_amount: number; savings_status: string }>(
        "select id, savings_amount, savings_status from monthly_plans where user_id = $1 and month = $2",
        [userId, month()],
      );
      const plan = rows[0];
      if (!plan) throw new AppError(404, "Set up this month's plan first", "no_plan");
      if (plan.savings_status === "paid") return void res.json(await reply(userId, "savings", plan.id)); // already done
      if (plan.savings_status !== "awaiting_payment") {
        throw new AppError(409, "Open the payment first", "savings_not_pending");
      }
      targetId = plan.id;
      amount = plan.savings_amount;
    } else {
      if (!b.expenseId) throw new AppError(400, "expenseId is required", "invalid_input");
      const { rows } = await db.query<{ id: string; amount: number; status: string }>(
        "select id, amount, status from expenses where id = $1 and user_id = $2",
        [b.expenseId, userId],
      );
      const e = rows[0];
      if (!e) throw new AppError(404, "Expense not found", "not_found");
      if (e.status === "confirmed") return void res.json(await reply(userId, "expense", e.id)); // already done
      if (e.status !== "pending_payment") throw new AppError(409, `This expense is already ${e.status}`, "expense_not_pending");
      targetId = e.id;
      amount = e.amount;
    }

    // 2. The proof
    const sms = b.smsText?.trim() ?? "";
    let txnId: string | null = null;
    if (sms) {
      txnId = checkMomoSms(sms, { amount, phone: b.phone }, { checkRecipient: cfg.paymentCheckRecipient });
    } else if (!cfg.fakePayments) {
      throw new AppError(400, "Paste the MTN confirmation message to prove the payment", "PAYMENT_PROOF_REQUIRED");
    }

    // 3. Save the payment and mark the target paid, together or not at all
    try {
      await withTransaction(db, async (tx) => {
        await tx.query(
          `insert into payments (id, user_id, purpose, target_id, amount, recipient_phone, txn_id, proof, created_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [randomUUID(), userId, b.purpose, targetId, amount, phoneKey(b.phone), txnId, sms || null, clock()],
        );
        if (b.purpose === "savings") {
          await tx.query("update monthly_plans set savings_status = 'paid', updated_at = $1 where id = $2", [clock(), targetId]);
        } else {
          await tx.query("update expenses set status = 'confirmed', updated_at = $1 where id = $2", [clock(), targetId]);
        }
      });
    } catch (e) {
      // The unique transaction id stops the same SMS from paying twice
      if ((e as { code?: string }).code === "23505" || /unique|duplicate/i.test((e as Error).message)) {
        throw new AppError(409, "That payment message was already used", "PAYMENT_ALREADY_USED");
      }
      throw e;
    }
    await cache.del(keys.plan(userId, month()), keys.expenses(userId, month()));
    res.json(await reply(userId, b.purpose, targetId));
  });

  // The answer has the same shape the app already knows: { plan } or { expense }
  async function reply(userId: string, purpose: "savings" | "expense", id: string) {
    if (purpose === "savings") {
      const { rows } = await db.query<{ month: string; available_amount: number; savings_amount: number; savings_status: string }>(
        "select month, available_amount, savings_amount, savings_status from monthly_plans where id = $1", [id]);
      const p = rows[0];
      return { plan: { month: p.month, availableAmount: p.available_amount, savingsAmount: p.savings_amount, savingsStatus: p.savings_status } };
    }
    const { rows } = await db.query<{ id: string; category_id: string; custom_name: string | null; amount: number; spent_on: string; status: string }>(
      "select id, category_id, custom_name, amount, spent_on, status from expenses where id = $1 and user_id = $2", [id, userId]);
    const e = rows[0];
    return { expense: { id: e.id, categoryId: e.category_id, ...(e.custom_name ? { customName: e.custom_name } : {}), amount: e.amount, spentOn: e.spent_on, status: e.status } };
  }

  return r;
}
