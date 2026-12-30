import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import * as Vue from 'vue'
import ReceivablesList from './ReceivablesList.vue'

for (const [name, value] of Object.entries(Vue)) vi.stubGlobal(name, value)
const api = vi.fn()
vi.mock('~/composables/core/useFetch', () => ({ useFetch: () => ({ apiFetch: api }) }))
const user = Vue.ref({ role: 'manager' })
vi.stubGlobal('useAuth', () => ({ user }))
vi.stubGlobal('useBranches', () => ({ branches: Vue.ref([{ id: 'b1', name: '總店' }]), fetchBranches: vi.fn() }))

const base = {
  contractId: 'c1', contractNo: 'CT-1', contractStatus: 'ACTIVE', memberId: 'm1', memberName: '王小明', branchId: 'b1', branchName: '總店',
  id: 'r1', dueDate: '2026-12-01', amount: '4000.00', paid: '1500.00', writtenOff: '0.00', outstanding: '2500.00', overdue: true
}
const rows = [base, { ...base, contractId: 'c2', contractNo: 'CT-2', id: null, dueDate: null, paid: '0.00', outstanding: '4000.00', overdue: false }]

beforeEach(() => {
  vi.clearAllMocks()
  user.value = { role: 'manager' }
  api.mockResolvedValue({ success: true, data: rows, meta: { total: 45, page: 1, limit: 20, totalPages: 3 }, summary: { outstanding: 6500, overdue: 2500 } })
})

async function show() {
  const w = mount(ReceivablesList, { global: { stubs: {
    AppBadge: { props: ['label'], template: '<span class="badge">{{ label }}</span>' },
    NuxtLink: { props: ['to'], template: '<a :data-to="JSON.stringify(to)"><slot/></a>' },
    LoadingState: true, EmptyState: true, DataPagination: { emits: ['update:modelValue'], template: '<button data-testid="next" @click="$emit(\'update:modelValue\', 2)">2</button>' }
  } } })
  await flushPromises()
  const press = async (label: string) => {
    await w.findAll('button').find(b => b.text() === label)!.trigger('click')
    await flushPromises()
  }
  return { w, press }
}
const lastParams = () => api.mock.calls.at(-1)![1].params

it('totals what is owed and lists the unscheduled balance without a date', async () => {
  const { w } = await show()
  expect(lastParams()).toEqual({ state: 'open', page: 1, limit: 20 })
  expect(w.get('[data-testid="receivable-outstanding"]').text()).toBe('NT$6,500')
  expect(w.get('[data-testid="receivable-overdue"]').text()).toBe('NT$2,500')
  const items = w.findAll('li').map(li => li.text())
  expect(items[0]).toContain('逾期')
  expect(items[1]).toContain('未排期')
  expect(w.findAll('li')[0]!.findAll('a').map(a => a.attributes('data-to'))).toEqual(
    ['"/contracts/c1"', JSON.stringify({ path: '/payments/new', query: { contract: 'c1', member: 'm1' } })])
})

it('returns to the first page when the state or branch changes', async () => {
  const { w, press } = await show()
  await w.get('[data-testid="next"]').trigger('click')
  await flushPromises()
  expect(lastParams()).toMatchObject({ page: 2 })
  await press('已結束待處理')
  expect(lastParams()).toEqual({ state: 'ended', page: 1, limit: 20 })
  await w.get('select').setValue('b1')
  await flushPromises()
  expect(lastParams()).toEqual({ state: 'ended', branchId: 'b1', page: 1, limit: 20 })
})

it('leaves collecting on ended contracts to managers', async () => {
  user.value = { role: 'staff' }
  const { w, press } = await show()
  expect(w.text()).toContain('收款')
  await press('已結束待處理')
  expect(w.findAll('li')[0]!.findAll('a')).toHaveLength(1)
})

it('shows why the list failed and retries', async () => {
  api.mockRejectedValueOnce(new Error('沒有權限'))
  const { w, press } = await show()
  expect(w.get('[role="alert"]').text()).toContain('沒有權限')
  await press('重試')
  expect(w.findAll('li')).toHaveLength(2)
})
