// The monthly plan: how much the user has this month, how much they save, and whether the savings are paid.
// Every endpoint here needs a signed-in user and only ever touches that user's own plan.
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { cached, keys, type Cache } from "./cache.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { withTransaction } from "./db.js";
import { AppError } from "./errors.js";
import { requireAuth, userIdOf } from "./routes.js";
import { monthKeyIn } from "./time.js";

type SavingsStatus = "unpaid" | "awaiting_payment" | "paid";
type Row = {
  id: string; month: string; available_amount: number; savings_amount: number; savings_status: SavingsStatus;
};

// Same shape the app already uses (MonthlyPlan)
const toPlan = (r: Row) => ({
  month: r.month,
  availableAmount: r.available_amount,
  savingsAmount: r.savings_amount,
  savingsStatus: r.savings_status,
});

// Whole RWF only (BR10 in the design doc). The cap keeps the number inside the database's integer column.
const amount = z.number().int().min(1).max(2_000_000_000);
const planBody = z.object({ availableAmount: amount, savingsAmount: amount });

export function plansRouter(db: Db, cfg: Config, clock: () => Date, cache: Cache): Router {
  const r = Router();
  r.use(requireAuth(cfg));

  const currentMonth = () => monthKeyIn(clock(), cfg.timezone);

  async function findCurrent(userId: string): Promise<Row | undefined> {
    const { rows } = await db.query<Row>(
      "select id, month, available_amount, savings_amount, savings_status from monthly_plans where user_id = $1 and month = $2",
      [userId, currentMonth()],
    );
    return rows[0];
  }
  async function mustFindCurrent(userId: string): Promise<Row> {
    const row = await findCurrent(userId);
    if (!row) throw new AppError(404, "Set up this month's plan first", "no_plan");
    return row;
  }
  // Every change below ends by deleting the remembered plan, so the next read sees the new one
  const forget = (userId: string) => cache.del(keys.plan(userId, currentMonth()));
  async function setStatus(userId: string, id: string, status: SavingsStatus) {
    await db.query("update monthly_plans set savings_status = $1, updated_at = $2 where id = $3", [status, clock(), id]);
    await forget(userId);
  }

  // GET /plans/current  ->  { plan }  (plan is null when nothing is set up this month)
  r.get("/current", async (req, res) => {
    const userId = userIdOf(req);
    // Only the reading goes through the cache. Writes and the money checks always use the database.
    const plan = await cached(cache, keys.plan(userId, currentMonth()), async () => {
      const row = await findCurrent(userId);
      return row ? toPlan(row) : null;
    });
    res.json({ plan });
  });

  // PUT /plans/current  { availableAmount, savingsAmount }  ->  creates or edits this month's plan
  r.put("/current", async (req, res) => {
    const b = planBody.parse(req.body);
    const userId = userIdOf(req);
    if (b.savingsAmount > b.availableAmount) {
      throw new AppError(422, "Savings cannot be more than the amount you have this month", "SAVINGS_EXCEEDS_AVAILABLE");
    }
    // BR3: the new numbers must still leave room for the budgets that already exist
    const { rows: sums } = await db.query<{ total: number | string | null }>(
      "select coalesce(sum(limit_amount), 0) as total from budgets where user_id = $1 and month = $2",
      [userId, currentMonth()],
    );
    if (Number(sums[0]?.total ?? 0) > b.availableAmount - b.savingsAmount) {
      throw new AppError(422, "Your budgets are more than what is left after savings", "BUDGET_EXCEEDS_AVAILABLE");
    }
    const now = clock();
    const existing = await findCurrent(userId);
    if (!existing) {
      await db.query(
        `insert into monthly_plans (id, user_id, month, available_amount, savings_amount, savings_status, created_at, updated_at)
         values ($1,$2,$3,$4,$5,'unpaid',$6,$6)`,
        [randomUUID(), userId, currentMonth(), b.availableAmount, b.savingsAmount, now],
      );
    } else if (existing.available_amount !== b.availableAmount || existing.savings_amount !== b.savingsAmount) {
      // Any change must be paid again (BR2). Sending the same numbers again changes nothing.
      await db.query(
        "update monthly_plans set available_amount = $1, savings_amount = $2, savings_status = 'unpaid', updated_at = $3 where id = $4",
        [b.availableAmount, b.savingsAmount, now, existing.id],
      );
    }
    await forget(userId);
    res.json({ plan: toPlan(await mustFindCurrent(userId)) });
  });

  // The most recent earlier month that has a plan (with how many budgets it had)
  async function findPrevious(userId: string) {
    const { rows } = await db.query<Row>(
      `select id, month, available_amount, savings_amount, savings_status from monthly_plans
       where user_id = $1 and month < $2 order by month desc limit 1`,
      [userId, currentMonth()],
    );
    const p = rows[0];
    if (!p) return undefined;
    const b = await db.query<{ category_id: string; limit_amount: number }>(
      "select category_id, limit_amount from budgets where user_id = $1 and month = $2 order by category_id",
      [userId, p.month],
    );
    return { plan: p, budgets: b.rows };
  }

  // GET /plans/previous  ->  { previous: { month, availableAmount, savingsAmount, budgetCount } | null }
  // The app uses it to offer "Start this month like last month".
  r.get("/previous", async (req, res) => {
    const prev = await findPrevious(userIdOf(req));
    res.json({
      previous: prev
        ? {
            month: prev.plan.month,
            availableAmount: prev.plan.available_amount,
            savingsAmount: prev.plan.savings_amount,
            budgetCount: prev.budgets.length,
          }
        : null,
    });
  });

  // POST /plans/current/carry-forward  ->  { plan, budgets }
  // Copies last month's plan numbers and budget limits into this month. Savings start UNPAID: every month's savings are paid again.
  r.post("/current/carry-forward", async (req, res) => {
    const userId = userIdOf(req);
    if (await findCurrent(userId)) throw new AppError(409, "This month already has a plan", "plan_exists");
    const prev = await findPrevious(userId);
    if (!prev) throw new AppError(404, "There is no earlier month to copy", "no_previous_plan");
    const now = clock();
    const month = currentMonth();
    await withTransaction(db, async (tx) => {
      await tx.query(
        `insert into monthly_plans (id, user_id, month, available_amount, savings_amount, savings_status, created_at, updated_at)
         values ($1,$2,$3,$4,$5,'unpaid',$6,$6)`,
        [randomUUID(), userId, month, prev.plan.available_amount, prev.plan.savings_amount, now],
      );
      for (const b of prev.budgets) {
        await tx.query(
          `insert into budgets (id, user_id, month, category_id, limit_amount, created_at, updated_at)
           values ($1,$2,$3,$4,$5,$6,$6)`,
          [randomUUID(), userId, month, b.category_id, b.limit_amount, now],
        );
      }
    });
    await cache.del(keys.plan(userId, month), keys.budgets(userId, month));
    res.status(201).json({
      plan: toPlan(await mustFindCurrent(userId)),
      budgets: prev.budgets.map((b) => ({ categoryId: b.category_id, limitAmount: b.limit_amount })),
    });
  });

  // POST /plans/current/savings/awaiting  ->  the user opened the payment pop-up
  r.post("/current/savings/awaiting", async (req, res) => {
    const row = await mustFindCurrent(userIdOf(req));
    if (row.savings_status === "paid") throw new AppError(409, "Savings are already paid for this month", "already_paid");
    await setStatus(userIdOf(req), row.id, "awaiting_payment");
    res.json({ plan: toPlan({ ...row, savings_status: "awaiting_payment" }) });
  });

  // POST /plans/current/savings/cancel  ->  the user closed the payment pop-up without paying
  r.post("/current/savings/cancel", async (req, res) => {
    const row = await mustFindCurrent(userIdOf(req));
    if (row.savings_status === "awaiting_payment") {
      await setStatus(userIdOf(req), row.id, "unpaid");
      row.savings_status = "unpaid";
    }
    res.json({ plan: toPlan(row) });
  });

  // POST /plans/current/savings/paid  ->  TEMPORARY. Today the app just says "I paid" and we believe it.
  // Step 11 replaces this with a real MoMo check, and then this endpoint goes away.
  r.post("/current/savings/paid", async (req, res) => {
    if (!cfg.fakePayments) throw new AppError(403, "Payments are confirmed by the server only", "payment_not_allowed");
    const row = await mustFindCurrent(userIdOf(req));
    if (row.savings_status !== "awaiting_payment") {
      throw new AppError(409, "Open the payment first", "savings_not_pending");
    }
    await setStatus(userIdOf(req), row.id, "paid");
    res.json({ plan: toPlan({ ...row, savings_status: "paid" }) });
  });

  return r;
}
