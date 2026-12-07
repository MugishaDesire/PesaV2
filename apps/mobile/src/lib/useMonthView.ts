// src/lib/useMonthView.ts
// One place that answers "what month is the user looking at, and what is in it?"
// The month is shared by Home, Expenses, Budgets and Reports (it lives in AppContext), so picking a month on Home and then
// tapping Expenses or Budgets keeps the same month.
//   - This month: the live data, which can be changed.
//   - Any earlier month: loaded from the server (GET /history/:month) and VIEW ONLY (readOnly = true).
import { useEffect, useState } from "react";
import { getMonth, getMonths, type ApiMonth } from "./api";
import { useApp } from "./AppContext";
import { monthKey } from "./format";
import { lastMonths } from "../components/MonthChips";
import { Budget, Expense, MonthlyPlan, spentByCategory } from "./mockData";

export type MonthView = {
  month: string; // "2026-11"
  thisMonth: string; // "2026-12"
  isCurrent: boolean;
  readOnly: boolean; // true for every month except this one
  months: string[]; // pills, newest first
  setMonth: (m: string) => void;
  plan: MonthlyPlan | null;
  budgets: Budget[];
  expenses: Expense[];
  spent: Record<string, number>; // confirmed spending per category
  loading: boolean; // an earlier month is being loaded
  failed: boolean; // it could not be loaded
};

// Earlier months never change, so each one is fetched once per sign-in and shared by every screen (Home, Expenses, Budgets,
// Reports). While a request is on its way, screens that ask for the same month wait for that one instead of sending another.
const pastCache = new Map<string, ApiMonth>();
const pastInflight = new Map<string, Promise<ApiMonth>>();
function loadPastMonth(email: string, month: string): Promise<ApiMonth> {
  const key = `${email}|${month}`;
  const hit = pastCache.get(key);
  if (hit) return Promise.resolve(hit);
  let p = pastInflight.get(key);
  if (!p) {
    p = getMonth(month)
      .then((r) => {
        pastCache.set(key, r);
        return r;
      })
      .finally(() => pastInflight.delete(key));
    pastInflight.set(key, p);
  }
  return p;
}

export function useMonthView(): MonthView {
  const app = useApp();
  const thisMonth = monthKey();
  const month = app.viewMonth;
  const isCurrent = month === thisMonth;

  // The pills: months that have data on the server (this month always included). Offline: the last 6 months.
  const [months, setMonths] = useState<string[]>(lastMonths(6));
  useEffect(() => {
    let cancelled = false;
    getMonths()
      .then((r) => !cancelled && setMonths(r.months))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [app.plan?.month, app.user?.email]);

  // An earlier month, from the server
  const [past, setPast] = useState<ApiMonth | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (isCurrent) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    loadPastMonth(app.user?.email ?? "", month)
      .then((r) => !cancelled && setPast(r))
      .catch(() => !cancelled && (setPast(null), setFailed(true)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [month, isCurrent, app.user?.email]);

  if (isCurrent) {
    return {
      month, thisMonth, isCurrent, readOnly: false, months, setMonth: app.setViewMonth,
      plan: app.plan, budgets: app.budgets, expenses: app.expenses, spent: app.spent, loading: false, failed: false,
    };
  }
  const data = past && past.month === month ? past : null;
  const expenses: Expense[] = data?.expenses ?? [];
  return {
    month, thisMonth, isCurrent, readOnly: true, months, setMonth: app.setViewMonth,
    plan: data?.plan ?? null,
    budgets: data?.budgets ?? [],
    expenses,
    spent: spentByCategory(expenses),
    loading: loading || (!data && !failed),
    failed,
  };
}
