import { describe, it, expect, vi } from 'vitest'
import { shallowMount, flushPromises } from '@vue/test-utils'
import PayrollPage from './index.vue'

vi.stubGlobal('definePageMeta', vi.fn())
const confirm = vi.fn()
vi.stubGlobal('useConfirm', () => ({ confirm }))
const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
vi.stubGlobal('useToast', () => toast)
vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))

const mockApiFetch = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ data: [] })))
vi.mock('~/composables/core/useFetch', () => ({ useFetch: () => ({ apiFetch: mockApiFetch }) }))

const batchApproveSalary = vi.hoisted(() => vi.fn())
vi.mock('~/composables/hr', () => ({
  usePayroll: () => ({
    salaryRecords: ref([]),
    totalCount: ref(100),
    isLoading: ref(false),
    fetchSalaryRecords: vi.fn(),
    batchApproveSalary,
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

describe('hr/payroll/index.vue summary stats', () => {
  it('ignores an older period that answers after the newer one', async () => {
    let resolveOld!: (value: unknown) => void
    mockApiFetch.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve }))
      .mockResolvedValueOnce({ data: [{ status: 'PAID', net_salary: 2 }] })
    const vm = shallowMount(PayrollPage).vm as any
    vm.selectedPeriod = '2020-01'
    await flushPromises()
    resolveOld({ data: [{ status: 'PENDING', net_salary: 1 }] })
    await flushPromises()

    expect(vm.summaryStats).toMatchObject({ pending: 0, paid: 1, totalAmount: 2 })
  })
})

describe('hr/payroll/index.vue batch approval', () => {
  it('approves only after confirmation and names the slips the backend skipped', async () => {
    batchApproveSalary.mockResolvedValue({ approved_count: 1, skipped: [{ employee_name: '王甲', period: '2026-01', reason: '本人薪資' }] })
    const vm = shallowMount(PayrollPage).vm as any
    await flushPromises()
    vm.selectedIds = ['slip-1', 'slip-2']
    confirm.mockResolvedValueOnce(false)
    await vm.handleBatchApprove()
    expect(batchApproveSalary).not.toHaveBeenCalled()

    confirm.mockResolvedValueOnce(true)
    await vm.handleBatchApprove()
    expect(batchApproveSalary).toHaveBeenCalledWith(['slip-1', 'slip-2'])
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.warning).toHaveBeenCalledWith('已核准 1 筆；以下 1 筆未核准：王甲（2026-01）本人薪資')
    expect(vm.selectedIds).toEqual([])
  })
})
