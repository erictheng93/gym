export function normalizeContactPhone(phone: string): string {
  return phone.replace(/[ \t\r\n\f\v()-]/g, '').replace(/^(?:\+|00)?8860?(9[0-9]{8})$/, '0$1')
}

export const contactPhonePattern = /^(?!(?:\+|00)?8860?9)\+?\d{8,15}$/
