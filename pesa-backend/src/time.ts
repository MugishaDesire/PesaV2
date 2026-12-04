// "2026-11" for the month that `now` falls in, on the clock of the given timezone.
// (Just before midnight on the last day in UTC can already be the next month in Kigali.)
export function monthKeyIn(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")!.value;
  const month = parts.find((p) => p.type === "month")!.value;
  return `${year}-${month}`;
}
