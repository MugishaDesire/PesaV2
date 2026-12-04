// History: every month keeps its own plan, budgets and expenses, so every month has its own report.
//   GET /history          -> { months: ["2026-12", "2026-11", ...] }   months that have data, newest first (always includes this month)
//   GET /history/:month   -> { month, isCurrent, plan, budgets, expenses }   everything the Reports page needs for that month
// Read-only. Past months can be looked at but never changed from here.
import { Router } from "express";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { AppError } from "./errors.js";
import { requireAuth, userIdOf } from "./routes.js";
import { monthKeyIn } from "./time.js";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function historyRouter(db: Db, cfg: Config, clock: () => Date): Router {
  const r = Router();
  r.use(requireAuth(cfg));
  const currentMonth = () => monthKeyIn(clock(), cfg.timezone);

  r.get("/", async (req, res) => {
    const userId = userIdOf(req);
    const found = new Set<string>([currentMonth()]);
    for (const table of ["monthly_plans", "budgets", "expenses"]) {
      const { rows } = await db.query<{ month: string }>(`select distinct month from ${table} where user_id = $1`, [userId]);
      rows.forEach((x) => found.add(x.month));
    }
    // "YYYY-MM" sorts correctly as plain text. Months in the future cannot exist, but never show one anyway.
    const months = [...found].filter((m) => m <= currentMonth()).sort().reverse();
    res.json({ months });
  });

  r.get("/:month", async (req, res) => {
    const month = String(req.params.month);
    if (!MONTH.test(month)) throw new AppError(400, "Use the format YYYY-MM, like 2026-11", "invalid_input");
    if (month > currentMonth()) throw new AppError(400, "That month has not started yet", "future_month");
    const userId = userIdOf(req);

    const plan = (
      await db.query<{ month: string; available_amount: number; savings_amount: number; savings_status: string }>(
        "select month, available_amount, savings_amount, savings_status from monthly_plans where user_id = $1 and month = $2",
        [userId, month],
      )
    ).rows[0];
    const budgets = (
      await db.query<{ category_id: string; limit_amount: number }>(
        "select category_id, limit_amount from budgets where user_id = $1 and month = $2 order by category_id",
        [userId, month],
      )
    ).rows;
    const expenses = (
      await db.query<{ id: string; category_id: string; custom_name: string | null; amount: number; spent_on: string; status: string }>(
        `select id, category_id, custom_name, amount, spent_on, status from expenses
         where user_id = $1 and month = $2 order by spent_on desc, created_at desc`,
        [userId, month],
      )
    ).rows;

    res.json({
      month,
      isCurrent: month === currentMonth(),
      plan: plan
        ? { month: plan.month, availableAmount: plan.available_amount, savingsAmount: plan.savings_amount, savingsStatus: plan.savings_status }
        : null,
      budgets: budgets.map((b) => ({ categoryId: b.category_id, limitAmount: b.limit_amount })),
      expenses: expenses.map((e) => ({
        id: e.id,
        categoryId: e.category_id,
        ...(e.custom_name ? { customName: e.custom_name } : {}),
        amount: e.amount,
        spentOn: e.spent_on,
        status: e.status,
      })),
    });
  });

  return r;
}
