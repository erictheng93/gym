/** Shorter breaks are just the walk between two sessions, not free time worth showing */
export const MIN_GAP_MINUTES = 30

export interface DaySlot { start: string, end?: string, minutes: number, cancelled: boolean }

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/**
 * Free minutes before each session of one day (sessions sorted by start, `start` as HH:mm).
 * null when there is no earlier session, the break is under MIN_GAP_MINUTES, or the session is cancelled.
 * Cancelled sessions do not count as busy time.
 */
export function freeGaps(slots: DaySlot[]): (number | null)[] {
  let busyUntil: number | null = null
  return slots.map((slot) => {
    if (slot.cancelled) return null
    const start = toMinutes(slot.start)
    const gap = busyUntil === null ? null : start - busyUntil
    busyUntil = Math.max(busyUntil ?? 0, slot.end ? toMinutes(slot.end) : start + slot.minutes)
    return gap !== null && gap >= MIN_GAP_MINUTES ? gap : null
  })
}

export function formatGap(minutes: number) {
  const h = Math.floor(minutes / 60), m = minutes % 60
  return `空檔 ${h ? `${h} 小時` : ''}${h && m ? ' ' : ''}${m ? `${m} 分` : ''}`
}
