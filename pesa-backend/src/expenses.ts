// Expenses: money the user spends from their budgets, for the current month.
//   BR5  an expense is saved as "pending_payment" and only counts after its payment is confirmed
//   BR2  expenses unlock only after this month's savings are paid
//   BR8  going over a category budget is only a warning in the app, so the server does not block it
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { cached, keys, type Cache } from "./cache.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { AppError } from "./errors.js";
import { requireAuth, userIdOf } from "./routes.js";
import { monthKeyIn } from "./time.js";

type Status = "pending_payment" | "confirmed" | "cancelled" | "expired";
type Row = {
  id: string; category_id: string; custom_name: string | null; amount: number; spent_on: string; status: Status;
};

// Same shape the app already uses (Expense)
const toExpense = (r: Row) => ({
  id: r.id,
  categoryId: r.category_id,
  ...(r.custom_name ? { customName: r.custom_name } : {}),
  amount: r.amount,
  spentOn: r.spent_on,
  status: r.status,
});

const COLUMNS = "id, category_id, custom_name, amount, spent_on, status";

const newExpense = z.object({
  categoryId: z.string().trim().min(1).max(64),
  customName: z.string().trim().min(1).max(60).optional(),
  amount: z.number().int().min(1).max(2_000_000_000),
  spentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD"),
});

function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function expensesRouter(db: Db, cfg: Config, clock: () => Date, cache: Cache): Router {
  const r = Router();
  r.use(requireAuth(cfg));

  const currentMonth = () => monthKeyIn(clock(), cfg.timezone);

  const forget = (userId: string) => cache.del(keys.expenses(userId, currentMonth()));

  async function list(userId: string) {
    const { rows } = await db.query<Row>(
      `select ${COLUMNS} from expenses where user_id = $1 and month = $2 order by spent_on desc, created_at desc`,
      [userId, currentMonth()],
    );
    return rows.map(toExpense);
  }

  async function mustFind(userId: string, id: string): Promise<Row> {
    const { rows } = await db.query<Row>(`select ${COLUMNS} from expenses where id = $1 and user_id = $2`, [id, userId]);
    if (!rows[0]) throw new AppError(404, "Expense not found", "not_found");
    return rows[0];
  }

  async function setStatus(id: string, status: Status) {
    await db.query("update expenses set status = $1, updated_at = $2 where id = $3", [status, clock(), id]);
  }

  // GET /expenses/current  ->  { expenses: [...] }  (newest first)
  r.get("/current", async (req, res) => {
    const userId = userIdOf(req);
    res.json({ expenses: await cached(cache, keys.expenses(userId, currentMonth()), () => list(userId)) });
  });

  // POST /expenses  { categoryId, customName?, amount, spentOn }  ->  201 { expense }  (saved as pending_payment)
  r.post("/", async (req, res) => {
    const b = newExpense.parse(req.body);
    if (!isRealDate(b.spentOn)) throw new AppError(400, "That date does not exist", "invalid_input");
    const userId = userIdOf(req);
    const { rows } = await db.query<{ savings_status: string }>(
      "select savings_status from monthly_plans where user_id = $1 and month = $2",
      [userId, currentMonth()],
    );
    if (rows[0]?.savings_status !== "paid") {
      throw new AppError(409, "Pay this month's savings first", "SAVINGS_REQUIRED"); // BR2
    }
    const id = randomUUID();
    const now = clock();
    await db.query(
      `insert into expenses (id, user_id, month, category_id, custom_name, amount, spent_on, status, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,'pending_payment',$8,$8)`,
      [id, userId, currentMonth(), b.categoryId, b.customName ?? null, b.amount, b.spentOn, now],
    );
    await forget(userId);
    res.status(201).json({ expense: toExpense(await mustFind(userId, id)) });
  });

  // Moves a pending expense to a new status. Anything that already left "pending" is final.
  function moveFromPending(path: string, to: Status, guard?: () => void) {
    r.post(`/:id/${path}`, async (req, res) => {
      guard?.();
      const userId = userIdOf(req);
      const row = await mustFind(userId, String(req.params.id));
      if (row.status === to) return void res.json({ expense: toExpense(row) }); // repeating is harmless
      if (row.status !== "pending_payment") {
        throw new AppError(409, `This expense is already ${row.status}`, "expense_not_pending");
      }
      await setStatus(row.id, to);
      await forget(userId);
      res.json({ expense: toExpense({ ...row, status: to }) });
    });
  }

  // POST /expenses/:id/paid  ->  TEMPORARY, like the savings one. Step 11 replaces it with a real MoMo check.
  moveFromPending("paid", "confirmed", () => {
    if (!cfg.fakePayments) throw new AppError(403, "Payments are confirmed by the server only", "payment_not_allowed");
  });
  // POST /expenses/:id/cancel  ->  the user closed the payment pop-up
  moveFromPending("cancel", "cancelled");
  // POST /expenses/:id/expire  ->  the payment window ran out
  moveFromPending("expire", "expired");

  return r;
}
