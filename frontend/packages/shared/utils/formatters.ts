/**
 * 日期格式化工具
 */

export interface DateFormatOptions {
  /** 是否包含年份 */
  year?: boolean
  /** 是否包含時間 */
  time?: boolean
  /** 語言 */
  locale?: string
}

const numberFormatCache = new Map<string, Intl.NumberFormat>()
function getCachedNumberFormat(locale: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}:${options ? JSON.stringify(options) : ''}`
  let fmt = numberFormatCache.get(key)
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, options)
    numberFormatCache.set(key, fmt)
  }
  return fmt
}

const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>()
function getCachedDateTimeFormat(locale: string, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}:${options ? JSON.stringify(options) : ''}`
  let fmt = dateTimeFormatCache.get(key)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, options)
    dateTimeFormatCache.set(key, fmt)
  }
  return fmt
}

/**
 * 格式化日期為繁體中文格式
 *
 * @example
 * formatDate('2024-01-15') // '2024年1月15日'
 * formatDate('2024-01-15', { year: false }) // '1月15日'
 * formatDate('2024-01-15T10:30:00', { time: true }) // '2024年1月15日 10:30'
 */
export function formatDate(
  dateStr: string | Date | null | undefined,
  options: DateFormatOptions = {}
): string {
  if (!dateStr) return '—'

  const { year = true, time = false, locale = 'zh-TW' } = options
  const date = typeof dateStr === 'string' ? new Date(dateStr) : dateStr

  if (isNaN(date.getTime())) return '—'

  const dateOptions: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric'
  }

  if (year) {
    dateOptions.year = 'numeric'
  }

  if (time) {
    dateOptions.hour = '2-digit'
    dateOptions.minute = '2-digit'
  }

  return getCachedDateTimeFormat(locale, dateOptions).format(date)
}

/**
 * 格式化相對時間
 *
 * @example
 * formatRelativeTime(new Date()) // '剛剛'
 * formatRelativeTime(new Date(Date.now() - 3600000)) // '1 小時前'
 */
export function formatRelativeTime(
  date: Date | string | null | undefined,
  locale = 'zh-TW'
): string {
  if (!date) return ''
  const now = new Date()
  const target = typeof date === 'string' ? new Date(date) : date
  if (isNaN(target.getTime())) return ''

  const diffMs = now.getTime() - target.getTime()
  const diffSec = Math.floor(diffMs / 1000)
  const diffMin = Math.floor(diffSec / 60)
  const diffHour = Math.floor(diffMin / 60)
  const diffDay = Math.floor(diffHour / 24)

  if (diffSec < 60) return '剛剛'
  if (diffMin < 60) return `${diffMin} 分鐘前`
  if (diffHour < 24) return `${diffHour} 小時前`
  if (diffDay < 7) return `${diffDay} 天前`

  return formatDate(target, { locale })
}

/**
 * 格式化貨幣（新台幣固定顯示為 NT$，不留空格）
 *
 * @example
 * formatCurrency(1000) // 'NT$1,000'
 * formatCurrency('-500.00') // '-NT$500' (API numeric strings accepted)
 * formatCurrency(1000, { currency: 'USD' }) // 'US$1,000'
 */
export function formatCurrency(
  amount: number | string | null | undefined,
  options: { currency?: string; locale?: string; maximumFractionDigits?: number } = {}
): string {
  const value = typeof amount === 'string' ? Number(amount) : amount
  if (value == null || Number.isNaN(value)) return '—'

  const { currency = 'TWD', locale = 'zh-TW' } = options

  const parts = getCachedNumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: options.maximumFractionDigits ?? 0
  }).formatToParts(value)
  // zh-TW renders TWD as a bare "$", which reads as US dollars
  return parts.map(p => (p.type === 'currency' && currency === 'TWD' ? 'NT$' : p.value)).join('')
}

/**
 * 格式化數字（加千分位）
 *
 * @example
 * formatNumber(1000) // '1,000'
 */
export function formatNumber(
  num: number | null | undefined,
  locale = 'zh-TW'
): string {
  if (num == null) return '—'
  return getCachedNumberFormat(locale).format(num)
}

const TW_MOBILE_REGEX = /^09\d{8}$/
const TW_LANDLINE_REGEX = /^0\d{8,9}$/

/**
 * 格式化電話號碼
 *
 * @example
 * formatPhone('0912345678') // '0912-345-678'
 */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return '—'

  // 台灣手機格式
  if (TW_MOBILE_REGEX.test(phone)) {
    return `${phone.slice(0, 4)}-${phone.slice(4, 7)}-${phone.slice(7)}`
  }

  // 台灣市話格式
  if (TW_LANDLINE_REGEX.test(phone)) {
    const areaCode = phone.slice(0, 2)
    const rest = phone.slice(2)
    return `${areaCode}-${rest}`
  }

  return phone
}

/**
 * 星期名稱（週日起始，對應 Date.getDay()）
 */
export const DAY_OF_WEEK_NAMES = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'] as const

/**
 * 星期名稱（週一起始，用於週曆視圖）
 */
export const DAY_OF_WEEK_NAMES_MONDAY_FIRST = [...DAY_OF_WEEK_NAMES.slice(1), DAY_OF_WEEK_NAMES[0]] as const

/**
 * 取得中文星期名稱
 *
 * @example
 * getDayName(0) // '週日'
 * getDayName(1) // '週一'
 */
export function getDayName(dayIndex: number): string {
  return DAY_OF_WEEK_NAMES[dayIndex] || ''
}

/**
 * 格式化日期為 M/D (週X) 格式
 *
 * @example
 * formatDateWithDay('2024-01-15') // '1/15 (週一)'
 */
export function formatDateWithDay(dateStr: string | null | undefined): string {
  if (!dateStr) return '—'
  const date = new Date(dateStr)
  if (isNaN(date.getTime())) return '—'
  const month = date.getMonth() + 1
  const day = date.getDate()
  const dayName = DAY_OF_WEEK_NAMES[date.getDay()]
  return `${month}/${day} (${dayName})`
}
