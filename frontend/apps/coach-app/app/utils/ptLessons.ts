import type { CoachPtSession } from '../composables/useCoachPt'

export const ptSizeLabels = ['一對一', '一對二', '一對三', '一對四']

export function ptLessons(rows: CoachPtSession[]) {
  const groups = new Map<string, CoachPtSession[]>()
  for (const row of rows) {
    const key = row.groupId ?? row.id
    const seats = groups.get(key)
    if (seats) seats.push(row)
    else groups.set(key, [row])
  }
  return Array.from(groups.values(), seats => {
    const active = seats.filter(s => s.status !== 'CANCELLED')
    // The lesson remains open for roll call until every booked seat is accounted for.
    const lead = active.find(s => s.status === 'BOOKED') ?? active.find(s => s.status === 'COMPLETED') ?? active[0] ?? seats[0]!
    const title = lead.groupId ? `${ptSizeLabels[lead.groupSize - 1]}・${lead.groupCount}／${lead.groupSize} 人` : ''
    const names = (active.length ? active : seats).map(s => s.memberName).join('、')
    return { ...lead, seats, active, title, names }
  })
}
export type PtLesson = ReturnType<typeof ptLessons>[number]
