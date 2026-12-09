import { sql, type SQLWrapper } from 'drizzle-orm';

export const normalizeMemberPhone = (phone: string) =>
  phone.replace(/[ \t\r\n\f\v()-]/g, '').replace(/^(?:\+|00)?8860?(9[0-9]{8})$/, '0$1');

// Used by the generated member phone column and the legacy OTP lookup.
export const normalizedPhoneSql = (phone: SQLWrapper) => sql<string>`regexp_replace(regexp_replace(${phone}, '[[:space:]()-]', '', 'g'), '^([+]|00)?8860?(9[0-9]{8})$', '0\\2')`;
