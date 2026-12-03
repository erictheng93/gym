export const DEFAULT_WEEKLY_TARGET = { targetDays: 3, targetMinutes: 150 } as const;

// Monday..Sunday range (YYYY-MM-DD) containing the given local date.
export function weekRange(today: string): { start: string; end: string } {
  const d = new Date(`${today}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  const fmt = (offset: number) => new Date(d.getTime() + offset * 86400000).toISOString().slice(0, 10);
  return { start: fmt(-back), end: fmt(6 - back) };
}
