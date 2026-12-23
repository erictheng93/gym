import { describe, it, expect, vi } from 'vitest'
import { shallowMount, flushPromises } from '@vue/test-utils'
import PayrollPage from './index.vue'

vi.stubGlobal('definePageMeta', vi.fn())
vi.stubGlobal('useConfirm', () => ({ confirm: vi.fn() }))
vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))

vi.mock('~/composables/hr', () => ({
  usePayroll: () => ({
    salaryRecords: ref([]),
    totalCount: ref(100),
    isLoading: ref(false),
    fetchSalaryRecords: vi.fn(),
    batchApproveSalary: vi.fn(),
    getStatusLabel: (s: string) => s,
    getStatusVariant: () => 'default',
    formatCurrency: (n: number) => `NT$${n}`
  }),
  useHrAccess: () => ({ canViewPayroll: ref(true), canWritePayroll: ref(true) })
}))

describe('hr/payroll/index.vue batch selection', () => {
  it.each([
    ['selectedPeriod', '2020-01'],
    ['selectedBranch', 'b-2'],
    ['selectedStatus', 'PAID'],
    ['currentPage', 2]
  ])('is cleared when %s changes the listed rows', async (key, value) => {
    const vm = shallowMount(PayrollPage).vm as any
    await flushPromises()
    vm.selectedIds = ['slip-1']
    await flushPromises()

    vm[key] = value
    await flushPromises()

    expect(vm.selectedIds).toEqual([])
  })
})
