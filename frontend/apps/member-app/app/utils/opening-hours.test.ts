import { expect, it } from 'vitest'
import { isOpenAt } from './opening-hours'

const hours = { weekday: '09:00-22:00', weekend: '公休' }
const friday = (time: string) => new Date(`2026-12-25T${time}:00+08:00`)

it('compares with the Taipei clock and weekday', () => {
  expect(isOpenAt(hours, friday('08:59'))).toBe(false)
  expect(isOpenAt(hours, friday('09:00'))).toBe(true)
  expect(isOpenAt(hours, friday('22:00'))).toBe(false)
  expect(isOpenAt(hours, new Date('2026-12-26T12:00:00+08:00'))).toBe(false)
  expect(isOpenAt({ weekday: '00:00-24:00' }, friday('23:59'))).toBe(true)
})

it('does not guess when the gym has not given the hours', () => {
  expect(isOpenAt(null, friday('12:00'))).toBeNull()
  expect(isOpenAt({ weekday: '' }, friday('12:00'))).toBeNull()
})
