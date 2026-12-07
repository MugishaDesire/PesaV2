// src/app/(tabs)/expenses.tsx  (a tab page: the bar below it comes from the (tabs) layout)
import { useRouter } from "expo-router";
import { useCallback } from "react";
import Expenses from "../../screens/Expenses";

export default function ExpensesRoute() {
  const router = useRouter();
  // navigate (not push): switching to an open page does not stack another copy.
  // useCallback keeps `go` the same function between renders, so the page is not handed a "new" prop each time.
  const go = useCallback((path: string) => router.navigate(path as never), [router]);
  return <Expenses go={go} />;
}