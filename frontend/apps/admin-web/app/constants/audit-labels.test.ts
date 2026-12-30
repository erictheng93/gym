import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { auditValue, fieldLabels, resourceLabels } from './audit-labels'

// init.sql is generated from backend/src/db/schema.ts and CI keeps the two equal.
const root = resolve(__dirname, '../../../../..')
const sql = readFileSync(resolve(root, 'drizzle/schema/init.sql'), 'utf8')
const policy = readFileSync(resolve(root, 'backend/src/db/audit-tables.ts'), 'utf8')
const audited = [...policy.split('AUDITED_TABLES')[1]!.split('\n};')[0]!.matchAll(/^ {2}(\w+):/gm)].map(m => m[1]!)

it('names every audited table and each of its columns', () => {
  expect(audited.length).toBeGreaterThan(50)
  for (const table of audited) {
    expect(resourceLabels[table], table).toBeTruthy()
    const body = sql.match(new RegExp(`CREATE TABLE "${table}" \\(([\\s\\S]*?)\\n\\);`))![1]!
    const columns = [...body.matchAll(/^\s+"(\w+)" /gm)].map(m => m[1]!)
    expect(columns).toContain('id')
    for (const column of columns) expect(fieldLabels[column], `${table}.${column}`).toBeTruthy()
  }
})

it('shows a link reason starting with a timestamp verbatim', () => {
  const reason = '2026-12-30T10:30 核對紙本'
  expect(auditValue('legacy_contract_documents', 'link_reason', reason)).toBe(reason)
})

it.each([
  ['contract_templates', 'plan_type', 'TIME_BASED', '期限制'], ['contract_templates', 'plan_type', 'COUNT_BASED', '計次制'],
  ['members', 'status', 'SUSPENDED', '停權'], ['contracts', 'status', 'PAUSED', '暫停'], ['payments', 'type', 'INCOME', '收款'],
  ['ledger_entries', 'status', 'PENDING', '待確認'], ['ledger_entries', 'direction', 'EXPENSE', '支出'], ['ledger_entries', 'category', 'UTILITIES', '水電瓦斯'],
  ['classes', 'category', 'SUPPLIES', 'SUPPLIES'],
  ['leads', 'type', 'INCOME', 'INCOME'], ['classes', 'is_active', false, '否'], ['members', 'notes', null, '—'], ['members', 'height', 0, '0'],
  ['coupons', 'applicable_plans', ['a'], '["a"]'], ['members', 'birthday', '1990-01-01', '1990-01-01']
])('shows %s.%s %j as %s', (table, field, value, expected) => {
  expect(auditValue(table, field, value)).toBe(expected)
})
it('shows timestamps in Taipei time', () => {
  expect(auditValue('members', 'created_at', '2026-12-10T18:00:00+00:00')).toContain('2026/12/11')
})
