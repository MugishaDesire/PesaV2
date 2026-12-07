// src/lib/api.ts
// The app's door to the backend. Screens call these functions and never use fetch directly.
//
// Address of the backend:
//   - web browser / iOS simulator ........ http://localhost:4000
//   - Android emulator ................... http://10.0.2.2:4000   (the emulator's name for your computer)
//   - a real phone with Expo Go .......... http://<your computer's Wi-Fi IP>:4000
// For a real phone, create a file called .env in the APP folder with:
//   EXPO_PUBLIC_API_URL=http://192.168.1.20:4000
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

const DEFAULT_URL = Platform.OS === "android" ? "http://10.0.2.2:4000" : "http://localhost:4000";
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? DEFAULT_URL;

export type ApiUser = { id: string; name: string; email: string };
export type Tokens = { accessToken: string; refreshToken: string; expiresIn: number };
export type Created = { created: true; email: string };
export type OtpStarted = { otpRequired: true; email: string; resendAfterSeconds: number };

// Every failure becomes one of these, so screens can show a good message
export class ApiError extends Error {
  constructor(
    public status: number, // 0 = could not reach the server
    public code: string,   // e.g. "email_taken", "bad_credentials", "otp_invalid", "otp_locked", "otp_cooldown", "network"
    message: string,
    public retryAfterSeconds?: number,
    public fields?: { field: string; message: string }[],
  ) {
    super(message);
  }
}

async function request<T>(path: string, opts: { method?: "GET" | "POST" | "PUT"; body?: unknown; token?: string } = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let res: Response;
  try {
    res = await fetch(API_URL + path, {
      method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
      headers: {
        "Content-Type": "application/json",
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: controller.signal,
    });
  } catch {
    throw new ApiError(0, "network", "Could not reach the server. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }

  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* empty or non-JSON body */
  }
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? "error", e.message ?? "Something went wrong", e.retryAfterSeconds, e.fields);
  }
  return data as T;
}

// ---------- Auth calls (one per backend endpoint) ----------
// Sign up only creates the account. Signing in (logIn, then verifyCode) is where the 6-digit code is used.

export const signUp = (name: string, email: string, password: string) =>
  request<Created>("/auth/signup", { body: { name, email, password } });

export const logIn = (email: string, password: string) =>
  request<OtpStarted>("/auth/login", { body: { email, password } });

export const resendCode = (email: string) =>
  request<{ ok: true; resendAfterSeconds: number }>("/auth/otp/request", { body: { email } });

// Forgot password, in three steps: (1) a 6-digit code is emailed, (2) the code is verified on its own page and the server
// gives back a short-lived ticket, (3) the ticket and the new password are sent on the next page.
// The server answers "ok" in step 1 even for an email with no account, so nobody can use it to find out who has one.
export const forgotPassword = (email: string) =>
  request<{ ok: true; resendAfterSeconds: number }>("/auth/password/forgot", { body: { email } });

export const verifyResetCode = (email: string, code: string) =>
  request<{ resetToken: string }>("/auth/password/verify", { body: { email, code } });

export const resetPassword = (resetToken: string, newPassword: string) =>
  request<{ ok: true }>("/auth/password/reset", { body: { resetToken, newPassword } });

export const verifyCode = (email: string, code: string) =>
  request<{ user: ApiUser } & Tokens>("/auth/otp/verify", { body: { email, code } });

export const refreshTokens = (refreshToken: string) =>
  request<Tokens>("/auth/refresh", { body: { refreshToken } });

export const logOutOnServer = (refreshToken: string) =>
  request<{ ok: true }>("/auth/logout", { body: { refreshToken } });

export const getMe = (accessToken: string) => request<{ user: ApiUser }>("/me", { token: accessToken });

// ---------- Calls that need a signed-in user ----------

// Called when the saved sign-in can no longer be renewed (the app then shows the Login page)
let onSessionExpired: () => void = () => {};
export const setSessionExpiredHandler = (fn: () => void) => {
  onSessionExpired = fn;
};

// Only one renewal at a time. A refresh token works once, so two calls renewing together
// would look like a stolen token and the server would close the session.
let renewing: Promise<Session> | null = null;
function renewSession(old: Session): Promise<Session> {
  if (!renewing) {
    renewing = (async () => {
      try {
        const fresh = await refreshTokens(old.refreshToken);
        const next: Session = { user: old.user, ...fresh };
        await saveSession(next);
        return next;
      } finally {
        renewing = null;
      }
    })();
  }
  return renewing;
}

// Like request(), but adds the access token, and if it has expired renews it once and tries again
async function authed<T>(path: string, opts: { method?: "GET" | "POST" | "PUT"; body?: unknown } = {}): Promise<T> {
  const session = await loadSession();
  if (!session) {
    onSessionExpired();
    throw new ApiError(401, "unauthorized", "Please sign in again");
  }
  try {
    return await request<T>(path, { ...opts, token: session.accessToken });
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 401)) throw e;
    let fresh: Session;
    try {
      fresh = await renewSession(session);
    } catch (e2) {
      if (e2 instanceof ApiError && e2.status === 401) {
        await clearSession();
        onSessionExpired();
      }
      throw e2;
    }
    return request<T>(path, { ...opts, token: fresh.accessToken });
  }
}

// ---------- Monthly plan ----------

export type ApiPlan = {
  month: string; // "2026-11"
  availableAmount: number;
  savingsAmount: number;
  savingsStatus: "unpaid" | "awaiting_payment" | "paid";
};
type PlanReply = { plan: ApiPlan | null };

export const getPlan = () => authed<PlanReply>("/plans/current");
export const savePlan = (availableAmount: number, savingsAmount: number) =>
  authed<PlanReply>("/plans/current", { method: "PUT", body: { availableAmount, savingsAmount } });
export const savingsAwaiting = () => authed<PlanReply>("/plans/current/savings/awaiting", { body: {} });
export const savingsCancel = () => authed<PlanReply>("/plans/current/savings/cancel", { body: {} });
// The server decides the amount; it checks the pasted MTN message (see backend src/payments.ts)
export type PaymentProof = { phone: string; smsText: string };
export const savingsPaid = (proof: PaymentProof) =>
  authed<PlanReply>("/payments/confirm", { body: { purpose: "savings", ...proof } });

// ---------- Budgets ----------

export type ApiBudget = { categoryId: string; limitAmount: number };

export const getBudgets = () => authed<{ budgets: ApiBudget[] }>("/budgets/current");
// Replaces the whole set for this month. A category with limitAmount 0 is removed.
export const saveBudgetsOnServer = (budgets: ApiBudget[]) =>
  authed<{ budgets: ApiBudget[] }>("/budgets/current", { method: "PUT", body: { budgets } });

// ---------- Months and history ----------

// Everything one month's report needs. Past months are read-only.
export type ApiMonth = {
  month: string;
  isCurrent: boolean;
  plan: ApiPlan | null;
  budgets: ApiBudget[];
  expenses: ApiExpense[];
};
export const getMonths = () => authed<{ months: string[] }>("/history");
export const getMonth = (month: string) => authed<ApiMonth>(`/history/${month}`);

// "Start this month like last month"
export type PreviousPlan = { month: string; availableAmount: number; savingsAmount: number; budgetCount: number };
export const getPreviousPlan = () => authed<{ previous: PreviousPlan | null }>("/plans/previous");
export const carryForward = () =>
  authed<{ plan: ApiPlan; budgets: ApiBudget[] }>("/plans/current/carry-forward", { method: "POST" });

// ---------- Expenses ----------

export type ApiExpense = {
  id: string;
  categoryId: string;
  customName?: string;
  amount: number;
  spentOn: string; // "YYYY-MM-DD"
  status: "pending_payment" | "confirmed" | "cancelled" | "expired";
};

export const getExpenses = () => authed<{ expenses: ApiExpense[] }>("/expenses/current");
export const createExpense = (e: Omit<ApiExpense, "id" | "status">) =>
  authed<{ expense: ApiExpense }>("/expenses", { method: "POST", body: e });
// TEMPORARY until Step 11: the app says "I paid" and the server believes it
export const expensePaid = (id: string, proof: PaymentProof) =>
  authed<{ expense: ApiExpense }>("/payments/confirm", { body: { purpose: "expense", expenseId: id, ...proof } });
export const expenseCancel = (id: string) => authed<{ expense: ApiExpense }>(`/expenses/${id}/cancel`, { method: "POST" });
export const expenseExpire = (id: string) => authed<{ expense: ApiExpense }>(`/expenses/${id}/expire`, { method: "POST" });

// ---------- Remembering the sign-in on the phone ----------

const KEY = "pesa.session";
export type Session = { user: ApiUser } & Tokens;

export async function saveSession(s: Session): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage can fail in private windows; the user just has to sign in again next time */
  }
}

export async function loadSession(): Promise<Session | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export async function clearSession(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
