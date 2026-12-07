import { useRouter } from "expo-router";
import { useCallback } from "react";
import Reports from "../../screens/Reports";

export default function ReportsRoute() {
  const router = useRouter();

  const go = useCallback((path: string) => router.navigate(path as never), [router]);
  return <Reports go={go} />;
}