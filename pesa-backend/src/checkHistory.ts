// npm run check:history  - shows, for every user, which months have a plan, budgets and expenses in the database.
// Read-only: it never changes anything. Use it to see why a past month looks empty in the app.
import "dotenv/config";
import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const { rows } = await pool.query<{ email: string; month: string; plans: number; budgets: number; expenses: number; confirmed: number }>(`
  with m as (
    select user_id, month from monthly_plans
    union select user_id, month from budgets
    union select user_id, month from expenses
  )
  select u.email, m.month,
    (select count(*) from monthly_plans p where p.user_id = m.user_id and p.month = m.month)::int as plans,
    (select count(*) from budgets b where b.user_id = m.user_id and b.month = m.month)::int as budgets,
    (select count(*) from expenses e where e.user_id = m.user_id and e.month = m.month)::int as expenses,
    (select count(*) from expenses e where e.user_id = m.user_id and e.month = m.month and e.status = 'confirmed')::int as confirmed
  from m join users u on u.id = m.user_id
  order by u.email, m.month desc`);
console.table(rows);
await pool.end();
