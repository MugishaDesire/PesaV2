// Budgets: how the money left after savings is split between categories, for the current month.
// Rules from the design document:
//   BR2  budgets unlock only after this month's savings are paid
//   BR3  the budgets together cannot be more than  available amount - savings
//   BR10 only the current month can be changed, and amounts are whole RWF
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { cached, keys, type Cache } from "./cache.js";
import type { Config } from "./config.js";
import { withTransaction, type Db, type Queryable } from "./db.js";
import { AppError } from "./errors.js";
import { requireAuth, userIdOf } from "./routes.js";
import { monthKeyIn } from "./time.js";

type Row = { category_id: string; limit_amount: number };
const toBudget = (r: Row) => ({ categoryId: r.category_id, limitAmount: r.limit_amount });

const body = z.object({
  budgets: z
    .array(
      z.object({
        categoryId: z.string().trim().min(1).max(64),
        limitAmount: z.number().int().min(0).max(2_000_000_000), // 0 means "no budget for this category"
      }),
    )
    .max(100),
});

export function budgetsRouter(db: Db, cfg: Config, clock: () => Date, cache: Cache): Router {
  const r = Router();
  r.use(requireAuth(cfg));

  const currentMonth = () => monthKeyIn(clock(), cfg.timezone);

  async function list(q: Queryable, userId: string, month: string) {
    const { rows } = await q.query<Row>(
      "select category_id, limit_amount from budgets where user_id = $1 and month = $2 order by category_id",
      [userId, month],
    );
    return rows.map(toBudget);
  }

  // GET /budgets/current  ->  { budgets: [{ categoryId, limitAmount }] }
  r.get("/current", async (req, res) => {
    const userId = userIdOf(req);
    const month = currentMonth();
    res.json({ budgets: await cached(cache, keys.budgets(userId, month), () => list(db, userId, month)) });
  });

  // PUT /budgets/current  { budgets: [...] }  ->  replaces the whole set (this is what "Save Budgets" sends)
  r.put("/current", async (req, res) => {
    const b = body.parse(req.body);
    const userId = userIdOf(req);
    const month = currentMonth();
    const now = clock();

    const ids = b.budgets.map((x) => x.categoryId);
    if (new Set(ids).size !== ids.length) {
      throw new AppError(400, "Each category can only appear once", "invalid_input");
    }

    const { rows } = await db.query<{ available_amount: number; savings_amount: number; savings_status: string }>(
      "select available_amount, savings_amount, savings_status from monthly_plans where user_id = $1 and month = $2",
      [userId, month],
    );
    const plan = rows[0];
    if (!plan || plan.savings_status !== "paid") {
      throw new AppError(409, "Set and pay your savings first. Budgets unlock after that.", "SAVINGS_REQUIRED");
    }

    const kept = b.budgets.filter((x) => x.limitAmount > 0);
    const total = kept.reduce((sum, x) => sum + x.limitAmount, 0);
    if (total > plan.available_amount - plan.savings_amount) {
      throw new AppError(422, "Your budgets are more than what is left after savings", "BUDGET_EXCEEDS_AVAILABLE");
    }

    // Replace the set in one go, so a failure half way never leaves a half-saved budget
    await withTransaction(db, async (tx) => {
      await tx.query("delete from budgets where user_id = $1 and month = $2", [userId, month]);
      for (const x of kept) {
        await tx.query(
          `insert into budgets (id, user_id, month, category_id, limit_amount, created_at, updated_at)
           values ($1,$2,$3,$4,$5,$6,$6)`,
          [randomUUID(), userId, month, x.categoryId, x.limitAmount, now],
        );
      }
    });
    await cache.del(keys.budgets(userId, month)); // saved, so forget the old answer
    res.json({ budgets: await list(db, userId, month) });
  });

  return r;
}
