/** Set per branch in admin-web: '09:00-22:00', '公休', or '' when not given (backend/src/routes/branches.ts) */
export interface OpeningHours { weekday?: string; weekend?: string; holiday?: string }

/**
 * Whether the branch is open now in Taipei; null when today's hours are not given.
 * shortcut: a national holiday counts as a normal day, upgrade when a holiday calendar exists
 */
export function isOpenAt(hours: OpeningHours | null | undefined, now = new Date()): boolean | null {
  const taipei = new Date(now.getTime() + 8 * 3600_000)
  const today = [0, 6].includes(taipei.getUTCDay()) ? hours?.weekend : hours?.weekday
  if (!today) return null
  const [open, close] = today.split('-')
  if (!open || !close) return false
  const time = taipei.toISOString().slice(11, 16)
  return open <= time && time < close
}
