import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import * as Vue from 'vue'
import LedgerPage from './ledger.vue'

for (const [name, value] of Object.entries(Vue)) vi.stubGlobal(name, value)
const api = vi.fn()
vi.mock('~/composables/core/useFetch', () => ({ useFetch: () => ({ apiFetch: api }) }))
const exportList = vi.fn()
vi.mock('~/utils/export-list', () => ({ exportList: (...args: unknown[]) => exportList(...args) }))
const toast = { success: vi.fn(), error: vi.fn() }
vi.stubGlobal('useToast', () => toast)
vi.stubGlobal('definePageMeta', vi.fn())
vi.stubGlobal('useBranches', () => ({ branches: Vue.ref([{ id: 'b1', name: '總店' }, { id: 'b2', name: '二店' }]), fetchBranches: vi.fn() }))

const base = {
  source: 'LEDGER', branchId: 'b1', branchName: '總店', direction: 'EXPENSE', category: 'UTILITIES', amount: '1200.50', description: '十二月電費',
  entryDate: '2026-12-20', paymentMethod: 'CASH', status: 'CONFIRMED', voidReason: null, contractId: null, contractNo: null, memberName: null
}
const rows = [
  { ...base, id: 'done' },
  { ...base, id: 'wait', status: 'PENDING', direction: 'INCOME', category: 'VENUE_RENTAL', description: '場租', amount: '800.00' },
  { ...base, id: 'gone', status: 'VOIDED', voidReason: '重複登記' },
  { ...base, id: 'pay', source: 'CONTRACT', direction: 'INCOME', category: 'CONTRACT_PAYMENT', description: null, amount: '5000.00', contractId: 'c1', contractNo: 'CT-1', memberName: '王小明' }
]
const summary = { contractIncome: 5000, contractRefund: 300, otherIncome: 700, expense: 1200.5, net: 4199.5, pendingIncome: 800, pendingExpense: 0 }
// copies, like parsed JSON: the page writes on its rows
const listed = (data: unknown[], total = data.length) => ({ success: true, data: structuredClone(data), meta: { total, page: 1, limit: 20, totalPages: Math.ceil(total / 20) } })
const calls = (path: string, method?: string) => api.mock.calls.filter(([url, options]) => url === path && options?.method === method)

beforeEach(() => {
  vi.clearAllMocks()
  exportList.mockResolvedValue(undefined)
  api.mockImplementation(async (path: string) => path === '/ledger/summary' ? { success: true, data: summary } : path === '/ledger' ? listed(rows, 45) : { success: true, data: {} })
})

async function show() {
  const w = mount(LedgerPage, {
    global: { stubs: {
      PageHeader: { emits: ['action'], template: '<button data-testid="add" @click="$emit(\'action\')">新增收支</button>' },
      AppModal: { props: ['modelValue', 'title'], template: '<div v-if="modelValue" role="dialog"><h2>{{ title }}</h2><slot/><slot name="footer"/></div>' },
      AppBadge: { props: ['label'], template: '<span class="badge">{{ label }}</span>' },
      NuxtLink: { props: ['to'], template: '<a :href="to"><slot/></a>' },
      LoadingState: true, EmptyState: true, DataPagination: true
    } }
  })
  await flushPromises()
  const row = (id: string) => w.get(`[data-row="${id}"]`)
  const press = async (id: string, label: string) => {
    await row(id).findAll('button').find(b => b.text() === label)!.trigger('click')
    await flushPromises()
  }
  return { w, row, press }
}

it('shows the four totals from the API and keeps unconfirmed money apart', async () => {
  const { w } = await show()
  expect(w.get('[data-testid="ledger-income"]').text()).toBe('NT$5,700')
  expect(w.get('[data-testid="ledger-refund"]').text()).toBe('NT$300')
  expect(w.get('[data-testid="ledger-expense"]').text()).toBe('NT$1,200.5')
  expect(w.get('[data-testid="ledger-net"]').text()).toBe('NT$4,199.5')
  expect(w.get('[data-testid="ledger-pending"]').text()).toContain('NT$800')
})

it('offers each row only the actions its source and status allow', async () => {
  const { row } = await show()
  const buttons = (id: string) => row(id).findAll('button').map(b => b.text())
  expect(buttons('done')).toEqual(['作廢'])
  expect(buttons('wait')).toEqual(['確認', '編輯', '作廢'])
  expect(buttons('gone')).toEqual([])
  expect(row('gone').text()).toContain('重複登記')
  expect(buttons('pay')).toEqual([])
  expect(row('pay').get('a').attributes('href')).toBe('/contracts/c1')
})

it('sends every filter to the list and the export, and branch and dates to the totals', async () => {
  const { w } = await show()
  await w.get('[aria-label="分店"]').setValue('b2')
  await w.get('[aria-label="起始日期"]').setValue('2026-12-01')
  await w.get('[aria-label="結束日期"]').setValue('2026-12-31')
  await w.get('[aria-label="收支方向"]').setValue('EXPENSE')
  await w.get('[aria-label="分類"]').setValue('UTILITIES')
  await w.get('[aria-label="付款方式"]').setValue('CASH')
  await w.get('[aria-label="狀態"]').setValue('CONFIRMED')
  await flushPromises()
  const scope = { branchId: 'b2', from: '2026-12-01', to: '2026-12-31' }
  const filters = { ...scope, direction: 'EXPENSE', category: 'UTILITIES', method: 'CASH', status: 'CONFIRMED' }
  expect(calls('/ledger').at(-1)![1].params).toEqual({ ...filters, page: 1, limit: 20 })
  expect(calls('/ledger/summary').at(-1)![1].params).toEqual(scope)
  await w.get('[data-testid="export-ledger"]').trigger('click')
  expect(exportList).toHaveBeenCalledWith(expect.any(String), 'ledger', filters)
})

it('shows only the result of the last filter when an older response arrives later', async () => {
  const { w } = await show()
  let finishOld!: (value: unknown) => void
  api.mockImplementation(async (path: string, options: { params: { status?: string } }) => {
    if (path === '/ledger/summary') return { success: true, data: summary }
    if (options.params.status === 'PENDING') return new Promise(resolve => { finishOld = resolve })
    return listed([{ ...base, id: 'new', description: '新結果' }])
  })
  await w.get('[aria-label="狀態"]').setValue('PENDING')
  await flushPromises()
  await w.get('[aria-label="狀態"]').setValue('CONFIRMED')
  await flushPromises()
  finishOld(listed([{ ...base, id: 'old', description: '舊結果' }]))
  await flushPromises()
  expect(w.text()).toContain('新結果')
  expect(w.text()).not.toContain('舊結果')
})

it('says so and offers a retry when loading fails', async () => {
  api.mockRejectedValue(new Error('資料庫忙線'))
  const { w } = await show()
  expect(w.get('[role="alert"]').text()).toContain('資料庫忙線')
  api.mockImplementation(async (path: string) => path === '/ledger' ? listed(rows) : { success: true, data: summary })
  await w.get('[role="alert"] button').trigger('click')
  await flushPromises()
  expect(w.find('[role="alert"]').exists()).toBe(false)
  expect(w.findAll('[data-row]')).toHaveLength(4)
})

it('records an expense once, with categories of the chosen direction only', async () => {
  const { w } = await show()
  await w.get('[data-testid="add"]').trigger('click')
  const field = (label: string) => w.get('[role="dialog"]').get(`[name="${label}"]`)
  await field('direction').setValue('EXPENSE')
  expect(field('category').findAll('option').map(o => o.attributes('value'))).toEqual(['', 'MARKETING', 'SUPPLIES', 'UTILITIES', 'MAINTENANCE', 'OTHER_EXPENSE'])
  await field('category').setValue('SUPPLIES')
  await field('direction').setValue('INCOME')
  expect((field('category').element as HTMLSelectElement).value).toBe('')
  await field('direction').setValue('EXPENSE')
  await field('category').setValue('SUPPLIES')
  await field('branchId').setValue('b2')
  await field('amount').setValue('350.5')
  await field('entryDate').setValue('2026-12-10')
  await field('paymentMethod').setValue('CASH')
  await field('description').setValue(' 毛巾 ')
  const form = w.get('[role="dialog"] form')
  await Promise.all([form.trigger('submit'), form.trigger('submit')])
  await vi.waitFor(() => expect(w.find('[role="dialog"]').exists()).toBe(false))
  const posts = calls('/ledger', 'POST')
  expect(posts).toHaveLength(1)
  expect(posts[0]![1].body).toEqual({
    direction: 'EXPENSE', category: 'SUPPLIES', branchId: 'b2', amount: 350.5, entryDate: '2026-12-10', paymentMethod: 'CASH', description: '毛巾', status: 'CONFIRMED'
  })
  expect(posts[0]![1].headers['Idempotency-Key']).toBeTruthy()
})

it('keeps the form open with the reason when the server refuses the entry', async () => {
  const { w, press } = await show()
  await press('wait', '編輯')
  expect(w.get('[role="dialog"]').find('[name="branchId"]').exists()).toBe(false)
  await w.get('[role="dialog"] [name="description"]').setValue('場租（更正）')
  api.mockRejectedValueOnce(new Error('這筆收支已變更，請重新整理後再試'))
  await w.get('[role="dialog"] form').trigger('submit')
  await flushPromises()
  expect(calls('/ledger/wait', 'PATCH')[0]![1].body).toEqual({
    direction: 'INCOME', category: 'VENUE_RENTAL', amount: 800, entryDate: '2026-12-20', paymentMethod: 'CASH', description: '場租（更正）'
  })
  expect(w.get('[role="dialog"] [role="alert"]').text()).toContain('已變更，請重新整理')
})

it('confirms a pending entry with the amount and direction on screen, and reloads', async () => {
  const { press } = await show()
  const before = calls('/ledger').length
  await press('wait', '確認')
  expect(calls('/ledger/wait', 'PATCH')[0]![1].body).toEqual({ status: 'CONFIRMED', expected: { amount: 800, direction: 'INCOME' } })
  expect(calls('/ledger').length).toBe(before + 1)
})

it('voids only with a reason, and sends the status the user saw', async () => {
  const { w, press } = await show()
  await press('done', '作廢')
  const dialog = () => w.get('[role="dialog"]')
  const submit = () => dialog().get('button[type="submit"]')
  expect(submit().attributes('disabled')).toBeDefined()
  await dialog().get('textarea').setValue('   ')
  expect(submit().attributes('disabled')).toBeDefined()
  await dialog().get('form').trigger('submit')
  expect(calls('/ledger/done/void', 'POST')).toHaveLength(0)
  await dialog().get('textarea').setValue('金額打錯')
  await dialog().get('form').trigger('submit')
  await flushPromises()
  expect(calls('/ledger/done/void', 'POST')[0]![1].body).toEqual({ reason: '金額打錯', expectedStatus: 'CONFIRMED' })
  expect(w.find('[role="dialog"]').exists()).toBe(false)
})

it('clears the totals of the previous filter when the new one fails to load', async () => {
  const { w } = await show()
  api.mockRejectedValue(new Error('連線失敗'))
  await w.get('[aria-label="分店"]').setValue('b2')
  await flushPromises()
  expect(w.get('[role="alert"]').text()).toContain('連線失敗')
  expect(w.find('[data-testid="ledger-net"]').exists()).toBe(false)
})

it('locks only the row being confirmed, then shows it confirmed even if the reload fails', async () => {
  api.mockImplementation(async (path: string) => path === '/ledger/summary' ? { success: true, data: summary }
    : listed([...rows, { ...base, id: 'next', status: 'PENDING' }]))
  const { w, row, press } = await show()
  let answer!: (value: unknown) => void
  api.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
  await press('wait', '確認')
  expect(row('wait').findAll('button').every(b => b.attributes('disabled') !== undefined)).toBe(true)
  expect(row('next').findAll('button').some(b => b.attributes('disabled') !== undefined)).toBe(false)
  api.mockRejectedValue(new Error('資料庫忙線'))
  answer({ success: true, data: {} })
  await flushPromises()
  expect(row('wait').findAll('button').map(b => b.text())).toEqual(['作廢'])
  expect(w.findAll('[data-row]')).toHaveLength(5)
  expect(w.get('[role="alert"]').text()).toContain('資料庫忙線')
})

it('reloads the list when the server says the row changed', async () => {
  const { press } = await show()
  api.mockRejectedValueOnce(Object.assign(new Error('這筆收支已變更'), { status: 409 }))
  const before = calls('/ledger').length
  await press('wait', '確認')
  expect(toast.error).toHaveBeenCalledWith('這筆收支已變更')
  expect(calls('/ledger')).toHaveLength(before + 1)
})
