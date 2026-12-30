import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import * as Vue from 'vue'
import ContractInstalments from './ContractInstalments.vue'
import type { ReceivableState } from '~/composables/useReceivables'

for (const [name, value] of Object.entries(Vue)) vi.stubGlobal(name, value)
const api = vi.fn()
vi.mock('~/composables/core/useFetch', () => ({ useFetch: () => ({ apiFetch: api }) }))
const toast = { success: vi.fn(), error: vi.fn() }
vi.stubGlobal('useToast', () => toast)

const row = (values: Partial<ReceivableState>): ReceivableState =>
  ({ id: 'r1', dueDate: '2026-12-01', amount: '4000.00', paid: '0.00', writtenOff: '0.00', outstanding: '4000.00', overdue: false, ...values })
const collected = [
  row({ paid: '1500.00', outstanding: '2500.00', overdue: true }),
  row({ id: 'r2', dueDate: '2027-02-01', amount: '6000.00', outstanding: '6000.00' })
]
const unscheduled = [row({ id: null, dueDate: null, amount: '10000.00', outstanding: '10000.00' })]

beforeEach(() => {
  vi.clearAllMocks()
  api.mockResolvedValue({ success: true, data: [] })
})

function show(states: ReceivableState[], props: Record<string, unknown> = {}) {
  const w = mount(ContractInstalments, {
    props: { contractId: 'c1', status: 'ACTIVE', paidAmount: 0, canManage: true, states, ...props },
    global: { stubs: {
      AppModal: { props: ['modelValue', 'title'], template: '<div v-if="modelValue" role="dialog"><h2>{{ title }}</h2><slot/><slot name="footer"/></div>' },
      AppBadge: { props: ['label'], template: '<span class="badge">{{ label }}</span>' }
    } }
  })
  const press = async (label: string, index = 0) => {
    await w.findAll('button').filter(b => b.text() === label)[index]!.trigger('click')
    await flushPromises()
  }
  const submit = async () => {
    await w.get('form').trigger('submit')
    await flushPromises()
  }
  const buttons = () => w.findAll('button').map(b => b.text())
  return { w, press, submit, buttons }
}

it('shows what each instalment still owes and which one is overdue', () => {
  const { w } = show(collected, { paidAmount: 1500 })
  const items = w.findAll('li').map(li => li.text())
  expect(items[0]).toContain('第 1 期')
  expect(items[0]).toContain('逾期')
  expect(items[0]).toContain('未收 NT$2,500')
  expect(items[1]).toContain('2027-02-01')
  expect(items[1]).not.toContain('逾期')
})

it('schedules an unpaid contract, filling each new instalment with what is left', async () => {
  const { w, press, submit } = show(unscheduled, { paidAmount: 500 })
  await press('排分期')
  await w.get('[aria-label="第 1 期到期日"]').setValue('2027-01-31')
  await w.get('[aria-label="第 1 期金額"]').setValue('4000.5')
  expect(w.get('[data-testid="schedule-left"]').text()).toContain('NT$5,999.5')
  expect(w.get('button[type="submit"]').attributes('disabled')).toBeDefined()
  await press('新增一期')
  expect((w.get('[aria-label="第 2 期到期日"]').element as HTMLInputElement).value).toBe('2027-02-28')
  expect((w.get('[aria-label="第 2 期金額"]').element as HTMLInputElement).value).toBe('5999.5')
  await submit()
  expect(api).toHaveBeenCalledWith('/contracts/c1/receivables', { method: 'PUT', body: {
    items: [{ dueDate: '2027-01-31', amount: 4000.5 }, { dueDate: '2027-02-28', amount: 5999.5 }], expectedPaidAmount: 500
  } })
  expect(w.emitted('changed')).toHaveLength(1)
})

it('keeps the day of the month when adding instalments, following the last date set by hand', async () => {
  const { w, press } = show(unscheduled)
  const input = (no: number) => w.get(`[aria-label="第 ${no} 期到期日"]`)
  const dates = () => w.findAll('input[type="date"]').map(date => (date.element as HTMLInputElement).value)
  await press('排分期')
  await input(1).setValue('2026-12-30')
  for (let i = 0; i < 4; i++) await press('新增一期')
  expect(dates()).toEqual(['2026-12-30', '2027-01-30', '2027-02-28', '2027-03-30', '2027-04-30'])
  await input(4).setValue('2027-03-31')
  await input(5).setValue('2027-04-30')
  await press('新增一期')
  expect(dates().at(-1)).toBe('2027-05-31')
  await input(6).setValue('2027-06-15')
  await press('新增一期')
  expect(dates().at(-1)).toBe('2027-07-15')
})

it('adds after the last instalment of a saved schedule with moved dates', async () => {
  const { w, press } = show([row({}), row({ id: 'r2', dueDate: '2027-05-10' })])
  await press('重新排期')
  await press('新增一期')
  expect((w.get('[aria-label="第 3 期到期日"]').element as HTMLInputElement).value).toBe('2027-06-10')
})

it('re-plans from the current schedule only while nothing has been collected', async () => {
  const fresh = [row({}), row({ id: 'r2', dueDate: '2027-02-01', amount: '6000.00', outstanding: '6000.00' })]
  const { w, press } = show(fresh)
  await press('重新排期')
  expect((w.get('[aria-label="第 2 期金額"]').element as HTMLInputElement).value).toBe('6000')
  expect(show(collected).buttons()).not.toContain('重新排期')
  expect(show(unscheduled, { status: 'PAUSED' }).buttons()).toEqual([])
})

it('changes a due date and writes off the shown balance, each with a reason', async () => {
  const { w, press, submit } = show(collected)
  await press('改日期', 1)
  await w.get('input[type="date"]').setValue('2027-03-01')
  await w.get('textarea').setValue(' 會員要求延後 ')
  await submit()
  expect(api).toHaveBeenLastCalledWith('/receivables/r2', { method: 'PATCH', body: { dueDate: '2027-03-01', reason: '會員要求延後' } })
  await press('沖銷')
  await w.get('textarea').setValue('協議減免')
  await submit()
  expect(api).toHaveBeenLastCalledWith('/receivables/r1/write-off', { method: 'POST', body: { reason: '協議減免', expectedOutstanding: '2500.00' } })
})

it('keeps the dialog open with the reason the server gave', async () => {
  api.mockRejectedValueOnce(new Error('這期的未收金額已變更，請重新整理後再試'))
  const { w, press, submit } = show(collected)
  await press('沖銷')
  await w.get('textarea').setValue('協議減免')
  await submit()
  expect(w.get('[role="alert"]').text()).toContain('已變更')
  expect(w.emitted('changed')).toBeUndefined()
})

it('offers the front desk no changes', () => {
  expect(show(collected, { canManage: false }).buttons()).toEqual([])
  expect(show(unscheduled, { canManage: false }).buttons()).toEqual([])
})
