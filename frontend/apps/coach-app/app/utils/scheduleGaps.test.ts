import { describe, expect, it } from 'vitest'
import { formatGap, freeGaps } from './scheduleGaps'

const slot = (start: string, minutes = 60, cancelled = false) => ({ start, minutes, cancelled })

describe('freeGaps', () => {
  it('reports the break before a session, never before the first one', () => {
    expect(freeGaps([slot('09:00'), slot('12:30'), slot('13:30')])).toEqual([null, 150, null])
  })

  it('uses the scheduled end even when the nominal class is shorter', () => {
    expect(freeGaps([{ ...slot('09:00'), end: '10:30:00' }, slot('11:00')])).toEqual([null, 30])
  })

  it('ignores breaks shorter than 30 minutes', () => {
    expect(freeGaps([slot('09:00', 45), slot('10:00'), slot('11:30')])).toEqual([null, null, 30])
  })

  it('treats a cancelled session as free time', () => {
    expect(freeGaps([slot('09:00'), slot('11:00', 60, true), slot('14:00')])).toEqual([null, null, 240])
  })

  it('measures from the latest end when sessions overlap', () => {
    expect(freeGaps([slot('09:00', 180), slot('10:00'), slot('13:00')])).toEqual([null, null, 60])
  })
})

describe('formatGap', () => {
  it('formats hours and minutes', () => {
    expect([formatGap(30), formatGap(120), formatGap(150)]).toEqual(['空檔 30 分', '空檔 2 小時', '空檔 2 小時 30 分'])
  })
})
