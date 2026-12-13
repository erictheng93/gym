import { taipeiDate } from '@gym-nexus/shared/utils'

/** Taipei calendar day, YYYY-MM-DD */
export const todayTaipei = () => taipeiDate.format(new Date())

/** Decision 89: last day employed; back-dating is fine, at most 31 days ahead, never before hire */
export function resignDateError(date: string, hireDate?: string | null): string | null {
  if (!date) return '請填寫離職日'
  const latest = new Date(`${todayTaipei()}T00:00:00Z`)
  latest.setUTCDate(latest.getUTCDate() + 31)
  if (date > latest.toISOString().slice(0, 10)) return '離職日不可晚於今天之後 31 天'
  if (hireDate && date < hireDate) return '離職日不可早於到職日'
  return null
}
