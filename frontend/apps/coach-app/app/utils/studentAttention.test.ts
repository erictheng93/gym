import { describe, it, expect } from 'vitest'
import { studentsNeedingAttention } from './studentAttention'
import type { Student } from '../types/coach'

const student = (id: string, active_contracts: Student['active_contracts']) =>
  ({ id, full_name: id, active_contracts }) as Student
const pack = (remaining_counts: number) => ({ plan_name: '10堂課程包', end_date: '2027-06-30', remaining_counts, status: 'ACTIVE' })
const membership = (end_date: string) => ({ plan_name: '月費會員', end_date, remaining_counts: null, status: 'ACTIVE' })

describe('studentsNeedingAttention', () => {
  it('flags packs at 3 sessions or fewer and memberships ending within 14 days, most urgent first', () => {
    const result = studentsNeedingAttention([
      student('plenty', [pack(7)]),
      student('low', [pack(3)]),
      student('soon', [membership('2026-12-28T00:00:00.000Z')]),
      student('last', [pack(0)]),
      student('far', [membership('2027-01-02')]),
      student('expired', [membership('2026-12-17')]),
      student('legacy-count', 2),
      student('none', []),
    ], '2026-12-18')

    expect(result).toEqual([
      { id: 'last', full_name: 'last', reason: '10堂課程包 剩 0 堂' },
      { id: 'low', full_name: 'low', reason: '10堂課程包 剩 3 堂' },
      { id: 'soon', full_name: 'soon', reason: '月費會員 10 天後到期' },
    ])
  })

  it('reports the most urgent contract of a student with several, and "today" for the last day', () => {
    expect(studentsNeedingAttention([student('a', [membership('2027-12-11'), pack(1)]), student('b', [membership('2026-12-18')])], '2026-12-18'))
      .toEqual([{ id: 'b', full_name: 'b', reason: '月費會員 今天到期' }, { id: 'a', full_name: 'a', reason: '10堂課程包 剩 1 堂' }])
  })
})
