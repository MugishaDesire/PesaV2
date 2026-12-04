# Pesa backend (auth + OTP)

Node 20+, Express 5, PostgreSQL, TypeScript.

## Run
1. `npm install`
2. Copy `.env.example` to `.env`, set `DATABASE_URL`, `JWT_SECRET`, `OTP_SECRET`
3. `npm run migrate`  (creates the tables)
4. `npm run dev`      (http://localhost:4000)
5. `npm test`         (44 tests, no database needed)

In development with `OTP_DEV_CODE=123456`, every code is 123456 and is also printed in the server console.
With no `SMTP_HOST`, emails are printed in the console instead of sent.

## Endpoints
| Method | Path | Body | Result |
|---|---|---|---|
| POST | /auth/signup | name, email, password | 201 `{ created, email }` (creates the account; no code, no sign-in) |
| POST | /auth/login | email, password | 200 `{ otpRequired, email, resendAfterSeconds }` (a code is sent) |
| POST | /auth/otp/request | email | 200 `{ ok }` (resend; always the same answer) |
| POST | /auth/otp/verify | email, code | 200 `{ user, accessToken, refreshToken, expiresIn }` |
| POST | /auth/refresh | refreshToken | new token pair (old refresh token stops working) |
| POST | /auth/logout | refreshToken | `{ ok }` |
| GET | /me | Bearer accessToken | `{ user }` |
| GET | /plans/current | Bearer | `{ plan }` (null if not set up this month) |
| PUT | /plans/current | availableAmount, savingsAmount | `{ plan }` (whole RWF; savings <= available; a change resets savings to unpaid) |
| POST | /plans/current/savings/awaiting | - | `{ plan }` (payment pop-up opened) |
| POST | /plans/current/savings/cancel | - | `{ plan }` (pop-up closed) |
| POST | /plans/current/savings/paid | - | `{ plan }` (TEMPORARY, development only; replaced by MoMo verification) |
| GET | /budgets/current | Bearer | `{ budgets: [{ categoryId, limitAmount }] }` |
| PUT | /budgets/current | budgets: [{ categoryId, limitAmount }] | replaces the whole set. 409 SAVINGS_REQUIRED until savings are paid; 422 BUDGET_EXCEEDS_AVAILABLE if the total is more than available - savings; zero amounts are dropped |

The one-time code is only used at sign-in. The first successful code also confirms the email address.
Errors: `{ "error": { "code", "message" } }`. Codes: invalid_input, email_taken, bad_credentials, otp_invalid, otp_locked, otp_cooldown (has retryAfterSeconds), unauthorized.

## Rules built in
- Password hashed with bcrypt; OTP stored as a keyed hash, 6 digits, valid 10 min, 5 tries, one use.
- New code every 45 s at most; a new code cancels the old one.
- Login errors never say whether the email exists.
- Refresh tokens rotate; reusing an old one closes all sessions of that user.
- Access token 15 min, refresh token 30 days.

## Expenses (Step 10)

All need a signed-in user. Only the current month; only your own expenses.

| Method | Path | What it does |
|---|---|---|
| GET | /expenses/current | `{ expenses: [{ id, categoryId, customName?, amount, spentOn, status }] }`, newest first |
| POST | /expenses | `{ categoryId, customName?, amount, spentOn: "YYYY-MM-DD" }` -> 201, saved as `pending_payment`. 409 `SAVINGS_REQUIRED` until savings are paid |
| POST | /expenses/:id/paid | TEMPORARY (ALLOW_FAKE_PAYMENTS): pending -> `confirmed`. Replaced by real MoMo check in Step 11 |
| POST | /expenses/:id/cancel | pending -> `cancelled` |
| POST | /expenses/:id/expire | pending -> `expired` |

A confirmed expense is final (409 `expense_not_pending` if you try to cancel it). Going over a category budget is not blocked (BR8 is a warning in the app).

## Caching and Redis

`src/cache.ts` remembers the answers of `GET /plans/current`, `GET /budgets/current` and `GET /expenses/current` for 60 seconds, per user and per month.

- No `REDIS_URL` in `.env`: an in-memory cache (one server, nothing to install).
- `REDIS_URL=redis://localhost:6379`: Redis (shared by all server copies, survives restarts).
- Every write route deletes the keys it changes. Money rules (savings paid? expense pending?) always read the database.
- If the cache or Redis fails, requests fall back to the database; the API never breaks because of the cache.
- The start-up log says which one is used: `Cache: Redis` or `Cache: in-memory`.

## Payments (Step 11)

`POST /payments/confirm` is the only way a payment becomes "paid" in production.

Body: `{ purpose: "savings" | "expense", expenseId?, phone, smsText? }` (needs a token).

- The server decides the amount itself (the plan's savings, or the expense's amount).
- `smsText` is the MTN confirmation message. It must contain that amount, the phone that was paid, and a transaction id (`src/momoSms.ts`).
- The transaction id is stored in `payments.txn_id` (unique), so one message can pay only once.
- With `ALLOW_FAKE_PAYMENTS=true` (development) an empty `smsText` is accepted; the old `/savings/paid` and `/expenses/:id/paid` also still work. In production both are closed.
- Errors: `PAYMENT_PROOF_REQUIRED`, `PAYMENT_AMOUNT_MISMATCH`, `PAYMENT_RECIPIENT_MISMATCH`, `PAYMENT_TXN_MISSING` (422), `PAYMENT_ALREADY_USED` (409).

## Months, reports and carry-forward (Step 12)

Every month keeps its own plan, budgets and expenses, so every month has its own report.

| Method | Path | What it does |
|---|---|---|
| GET | /history | `{ months: ["2026-12","2026-11"] }` months that have data, newest first, always with this month |
| GET | /history/:month | `{ month, isCurrent, plan, budgets, expenses }` read-only; any past month, 400 `future_month` for a month that has not started |
| GET | /plans/previous | `{ previous: { month, availableAmount, savingsAmount, budgetCount } \| null }` last month that had a plan |
| POST | /plans/current/carry-forward | copies last month's plan and budget limits into this month (savings start unpaid). 409 `plan_exists`, 404 `no_previous_plan` |

## Forgot / reset password (Step 13)

| Method | Path | What it does |
|---|---|---|
| POST | /auth/password/forgot | `{ email }` -> emails a 6-digit reset code. Always `{ ok: true, resendAfterSeconds }`, even for an unknown email |
| POST | /auth/password/reset | `{ email, code, newPassword }` -> sets the new password. Code: 10 min, 5 tries, single use, and a login code cannot be used here. Signs out every device. The user then signs in again (password + sign-in code) |

Errors: `otp_invalid`, `otp_locked` (429), 400 `invalid_input` for a password under 8 characters.
