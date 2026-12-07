import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  ApiError,
  carryForward as carryForwardOnServer,
  clearSession,
  createExpense,
  expenseCancel,
  expenseExpire,
  expensePaid,
  getBudgets,
  getExpenses,
  getMe,
  getPlan,
  getPreviousPlan,
  loadSession,
  logOutOnServer,
  refreshTokens,
  saveBudgetsOnServer,
  savePlan,
  saveSession,
  savingsAwaiting,
  savingsCancel,
  savingsPaid,
  setSessionExpiredHandler,
  type PreviousPlan,
} from "./api";
import { monthKey } from "./format";
import {
  Budget,
  Expense,
  leftToAllocate,
  MonthlyPlan,
  spentByCategory,
  totalBudgeted,
} from "./mockData";
import type { PaymentEvidence } from "./payment";
import { ThemeProvider } from "./ThemeContext";

// ---------- Errors (same names as the design document, section 9) ----------

export type ErrorCode =
  | "SAVINGS_REQUIRED"
  | "BUDGET_EXCEEDS_AVAILABLE"
  | "SAVINGS_EXCEEDS_AVAILABLE"
  | "PAYMENT_PROOF_REQUIRED"
  | "PAYMENT_AMOUNT_MISMATCH"
  | "PAYMENT_RECIPIENT_MISMATCH"
  | "PAYMENT_TXN_MISSING"
  | "PAYMENT_ALREADY_USED"
  | "REQUEST_FAILED"; // the server could not be reached, or said no for another reason

const ERROR_MESSAGES: Record<ErrorCode, string> = {
  SAVINGS_REQUIRED:
    "Set and pay your savings first. Budgets unlock after that.",
  BUDGET_EXCEEDS_AVAILABLE:
    "Your budgets are more than what is left after savings.",
  SAVINGS_EXCEEDS_AVAILABLE:
    "Savings cannot be more than the amount you have this month.",
  PAYMENT_PROOF_REQUIRED:
    "Paste the MTN confirmation message to prove the payment.",
  PAYMENT_AMOUNT_MISMATCH:
    "The amount in that message is not the amount you have to pay.",
  PAYMENT_RECIPIENT_MISMATCH:
    "That message is not for a payment to the number you entered.",
  PAYMENT_TXN_MISSING:
    "Could not find the transaction id in that message. Paste the whole message.",
  PAYMENT_ALREADY_USED:
    "That payment message was already used for another payment.",
  REQUEST_FAILED:
    "Could not reach the server. Check your connection and try again.",
};

export function errorMessage(code: ErrorCode): string {
  return ERROR_MESSAGES[code];
}

// ---------- Shape of the shared memory ----------

type NewExpense = {
  categoryId: string;
  customName?: string;
  amount: number;
  spentOn: string;
};

type AppState = {
  // Data
  user: { email: string } | null;
  ready: boolean; // false while the app checks for a saved sign-in at startup
  planLoaded: boolean; // false until this user's plan has been fetched from the server
  plan: MonthlyPlan | null; // null = no setup yet this month
  viewMonth: string; // the month Home, Expenses, Budgets and Reports are showing ("2026-11")
  setViewMonth: (month: string) => void;
  previousPlan: PreviousPlan | null; // last month's plan, offered as a starting point when this month has none
  carryForward: () => Promise<{ plan: MonthlyPlan } | { error: ErrorCode }>;
  budgets: Budget[];
  expenses: Expense[];

  // Calculated from the data above
  spent: Record<string, number>; // confirmed spending per category
  left: number; // "left to allocate"

  // Account (the sign-in itself is done by the backend: see Login and VerifyOtp)
  login: (email: string) => void;
  logout: () => void;

  // Monthly setup
  // These talk to the server, so they are async. They return an error code, or null when it worked.
  setPlan: (
    availableAmount: number,
    savingsAmount: number,
  ) => Promise<ErrorCode | null>;
  markSavingsAwaiting: () => Promise<ErrorCode | null>;
  markSavingsPaid: (evidence: PaymentEvidence) => Promise<ErrorCode | null>;
  cancelSavingsPayment: () => Promise<void>;
  saveBudgets: (budgets: Budget[]) => Promise<ErrorCode | null>;

  // Expenses
  // Each one talks to the server. null = it worked, otherwise the reason it did not.
  addPendingExpense: (
    input: NewExpense,
  ) => Promise<{ id: string } | { error: ErrorCode }>;
  confirmExpense: (
    id: string,
    evidence: PaymentEvidence,
  ) => Promise<ErrorCode | null>;
  cancelExpense: (id: string) => Promise<ErrorCode | null>;
  expireExpense: (id: string) => Promise<ErrorCode | null>;
};

const AppContext = createContext<AppState | null>(null);

// ---------- The provider ----------

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AppState["user"]>(null);
  const [ready, setReady] = useState(false);
  const [planLoaded, setPlanLoaded] = useState(false);
  const [plan, setPlanState] = useState<MonthlyPlan | null>(null);
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [previousPlan, setPreviousPlan] = useState<PreviousPlan | null>(null);
  const [viewMonth, setViewMonth] = useState(monthKey()); // starts on this month
  const [expenses, setExpenses] = useState<Expense[]>([]);

  const spent = spentByCategory(expenses); // only confirmed ones count (BR5)
  const left = plan ? leftToAllocate(plan, budgets) : 0;

  // At startup: is there a saved sign-in on this device? If so, check it with the backend.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const saved = await loadSession();
        if (!saved) return;
        try {
          let me;
          try {
            me = await getMe(saved.accessToken);
          } catch (e) {
            // Access token expired: swap the refresh token for a new pair, then ask again
            if (!(e instanceof ApiError && e.status === 401)) throw e;
            const fresh = await refreshTokens(saved.refreshToken);
            await saveSession({ user: saved.user, ...fresh });
            me = await getMe(fresh.accessToken);
          }
          if (!cancelled) setUser({ email: me.user.email });
        } catch (e) {
          if (e instanceof ApiError && e.status === 0) {
            // Server not reachable (offline): trust the saved sign-in for now
            if (!cancelled) setUser({ email: saved.user.email });
          } else {
            await clearSession(); // the session is no longer valid: sign in again
          }
        }
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function login(email: string) {
    setUser({ email });
  }

  // Once someone is signed in, fetch their plan, budgets and expenses from the server
  useEffect(() => {
    if (!user) {
      setPlanLoaded(false);
      return;
    }
    let cancelled = false;
    // If one of the two cannot be fetched (offline), the other still loads
    Promise.all([
      getPlan()
        .then((r) => r.plan)
        .catch(() => undefined),
      getBudgets()
        .then((r) => r.budgets)
        .catch(() => undefined),
      getExpenses()
        .then((r) => r.expenses)
        .catch(() => undefined),
      getPreviousPlan()
        .then((r) => r.previous)
        .catch(() => undefined),
    ])
      .then(([p, b, x, prev]) => {
        if (cancelled) return;
        if (p !== undefined) setPlanState(p);
        if (b !== undefined) setBudgets(b);
        if (x !== undefined) setExpenses(x);
        if (prev !== undefined) setPreviousPlan(prev);
      })
      .finally(() => {
        if (!cancelled) setPlanLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.email]);

  // If the saved sign-in can no longer be renewed, drop everything and let the app show Login
  useEffect(() => {
    setSessionExpiredHandler(() => {
      setUser(null);
      setPlanState(null);
      setBudgets([]);
      setExpenses([]);
      setPreviousPlan(null);
      setViewMonth(monthKey());
    });
  }, []);

  function logout() {
    // Close the session on the server and erase the saved sign-in (errors do not matter: we are leaving)
    loadSession()
      .then((saved) =>
        saved ? logOutOnServer(saved.refreshToken).catch(() => {}) : undefined,
      )
      .finally(() => clearSession());
    setUser(null);
    setPlanState(null);
    setBudgets([]);
    setExpenses([]);
    setViewMonth(monthKey());
  }

  // A server answer we know (like BUDGET_EXCEEDS_AVAILABLE) keeps its code; anything else is "request failed"
  function toErrorCode(e: unknown): ErrorCode {
    return e instanceof ApiError && e.code in ERROR_MESSAGES
      ? (e.code as ErrorCode)
      : "REQUEST_FAILED";
  }

  // Runs one plan call on the server and stores the plan it answers with
  async function planCall(
    call: () => Promise<{ plan: MonthlyPlan | null }>,
  ): Promise<ErrorCode | null> {
    try {
      const r = await call();
      setPlanState(r.plan);
      return null;
    } catch (e) {
      return toErrorCode(e);
    }
  }

  // Copies last month's plan numbers and budget limits into this month. Savings start unpaid.
  async function carryForward(): Promise<
    { plan: MonthlyPlan } | { error: ErrorCode }
  > {
    try {
      const r = await carryForwardOnServer();
      setPlanState(r.plan);
      setBudgets(r.budgets);
      setPreviousPlan(null);
      return { plan: r.plan };
    } catch (e) {
      return { error: toErrorCode(e) };
    }
  }

  async function setPlan(
    availableAmount: number,
    savingsAmount: number,
  ): Promise<ErrorCode | null> {
    if (savingsAmount > availableAmount) return "SAVINGS_EXCEEDS_AVAILABLE";
    // The server saves it. Any change to savings must be paid again (BR2, BR9)
    return planCall(() => savePlan(availableAmount, savingsAmount));
  }

  async function markSavingsPaid(
    evidence: PaymentEvidence,
  ): Promise<ErrorCode | null> {
    if (plan?.savingsStatus === "paid") return null;
    if (plan?.savingsStatus !== "awaiting_payment") {
      const e = await planCall(savingsAwaiting); // the server wants "payment opened" before "paid"
      if (e) return e;
    }
    // The server checks the MTN message before it marks the savings as paid
    return planCall(() => savingsPaid(evidence));
  }

  async function cancelSavingsPayment(): Promise<void> {
    await planCall(savingsCancel);
  }

  async function saveBudgets(next: Budget[]): Promise<ErrorCode | null> {
    // Quick checks first, so the user gets an answer without waiting for the server
    if (!plan || plan.savingsStatus !== "paid") return "SAVINGS_REQUIRED"; // BR2
    if (totalBudgeted(next) > plan.availableAmount - plan.savingsAmount) {
      return "BUDGET_EXCEEDS_AVAILABLE"; // BR3
    }
    try {
      // The server checks the same rules again and stores the budgets
      const r = await saveBudgetsOnServer(
        next.map((b) => ({
          categoryId: b.categoryId,
          limitAmount: b.limitAmount,
        })),
      );
      setBudgets(r.budgets);
      return null;
    } catch (e) {
      return toErrorCode(e);
    }
  }

  // Saved on the server as pending: it does not count anywhere until the payment is confirmed (BR5)
  async function addPendingExpense(
    input: NewExpense,
  ): Promise<{ id: string } | { error: ErrorCode }> {
    try {
      const r = await createExpense(input);
      setExpenses((list) => [r.expense, ...list]);
      return { id: r.expense.id };
    } catch (e) {
      return { error: toErrorCode(e) };
    }
  }

  // Asks the server to change an expense's status, then shows the status the server answers with
  async function expenseCall(
    call: (id: string) => Promise<{ expense: Expense }>,
    id: string,
  ): Promise<ErrorCode | null> {
    try {
      const r = await call(id);
      setExpenses((list) => list.map((e) => (e.id === id ? r.expense : e)));
      return null;
    } catch (e) {
      return toErrorCode(e);
    }
  }

  // The value is rebuilt ONLY when one of these pieces of data changes. Before, a new object was made on every render of
  // this provider, so every mounted screen was told "something changed" and re-drew itself even when nothing had.
  // The actions below read `plan` and the setters, so `plan` is in the list and they are refreshed with it.
  const value: AppState = useMemo(
    () => ({
      user,
      ready,
      planLoaded,
      viewMonth,
      setViewMonth,
      previousPlan,
      carryForward,
      plan,
      budgets,
      expenses,
      spent,
      left,
      login,
      logout,
      setPlan,
      markSavingsAwaiting: () => planCall(savingsAwaiting),
      markSavingsPaid,
      cancelSavingsPayment,
      saveBudgets,
      addPendingExpense,
      confirmExpense: (id, evidence) =>
        expenseCall((i) => expensePaid(i, evidence), id),
      cancelExpense: (id) => expenseCall(expenseCancel, id),
      expireExpense: (id) => expenseCall(expenseExpire, id),
    }),
    [
      user,
      ready,
      planLoaded,
      viewMonth,
      previousPlan,
      plan,
      budgets,
      expenses,
      spent,
      left,
    ],
  );

  // ThemeProvider sits inside AppProvider, so the whole app can read the light / dark theme
  return (
    <ThemeProvider>
      <AppContext.Provider value={value}>{children}</AppContext.Provider>
    </ThemeProvider>
  );
}

// ---------- The hook screens use ----------

export function useApp(): AppState {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error("useApp must be used inside <AppProvider>");
  }
  return context;
}
