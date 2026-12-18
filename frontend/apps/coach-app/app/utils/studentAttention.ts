import type { Student } from '../types/coach'

/** A class pack is "running low" at this many sessions or fewer. */
export const LOW_SESSIONS = 3
/** A membership is "ending soon" within this many days. */
export const ENDING_SOON_DAYS = 14

export interface StudentAttention { id: string; full_name: string; reason: string }

/**
 * Students whose active contract is about to run out, most urgent first.
 * `today` is a local YYYY-MM-DD date, the same form as a contract's end_date.
 */
export function studentsNeedingAttention(students: Student[], today: string): StudentAttention[] {
  const dayMs = 86_400_000
  const found: (StudentAttention & { urgency: number })[] = []
  for (const student of students) {
    if (!Array.isArray(student.active_contracts)) continue
    let best: { reason: string; urgency: number } | null = null
    for (const contract of student.active_contracts) {
      let hit: { reason: string; urgency: number } | null = null
      if (contract.remaining_counts != null) {
        if (contract.remaining_counts <= LOW_SESSIONS) hit = { reason: `${contract.plan_name} 剩 ${contract.remaining_counts} 堂`, urgency: contract.remaining_counts }
      } else if (contract.end_date) {
        const days = Math.round((Date.parse(contract.end_date.slice(0, 10)) - Date.parse(today)) / dayMs)
        if (days >= 0 && days <= ENDING_SOON_DAYS) hit = { reason: `${contract.plan_name} ${days === 0 ? '今天' : `${days} 天後`}到期`, urgency: days }
      }
      if (hit && (!best || hit.urgency < best.urgency)) best = hit
    }
    if (best) found.push({ id: student.id, full_name: student.full_name, ...best })
  }
  return found.sort((a, b) => a.urgency - b.urgency).map(({ id, full_name, reason }) => ({ id, full_name, reason }))
}
