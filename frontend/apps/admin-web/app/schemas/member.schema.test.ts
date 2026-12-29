import { expect, it } from 'vitest'
import type { ApiMember } from '~/composables/useMembers'
import { memberFormToInput, memberToForm, updateMemberSchema } from './member.schema'

const member = { fullName: '測試會員', phone: '', address: ' 測試路 3 號 ', notes: '第一行\n第二行\n', idNumber: 'A123456789' } as ApiMember

it('preserves stored text and sends only intentional ID changes', () => {
  const form = memberToForm(member)
  expect(form.id_number).toBe(member.idNumber)
  const unchanged = memberFormToInput(form, form.id_number)
  expect(unchanged).toMatchObject({ address: member.address, notes: member.notes })
  expect(unchanged).not.toHaveProperty('idNumber')
  expect(memberFormToInput({ ...form, id_number: 'B23' }, form.id_number).idNumber).toBe('B23')
  expect(memberFormToInput({ ...form, id_number: '' }, form.id_number).idNumber).toBeNull()
})

it.each(['****6789', '****', null])('keeps an untouched hidden or absent ID out of the payload (%s)', idNumber => {
  const form = memberToForm({ ...member, idNumber })
  expect(form.id_number).toBe('')
  expect(memberFormToInput(form)).not.toHaveProperty('idNumber')
})

it.each([['id_number', 20], ['address', 200], ['notes', 2000]] as const)('checks the %s limit', (field, limit) => {
  const form = memberToForm(member)
  const valid = (n: number) => updateMemberSchema.safeParse({ ...form, [field]: 'A'.repeat(n) }).success
  expect(valid(limit)).toBe(true)
  expect(valid(limit + 1)).toBe(false)
})
