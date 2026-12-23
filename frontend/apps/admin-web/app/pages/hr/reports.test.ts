import { describe, it, expect, vi } from 'vitest'
import { shallowMount, flushPromises } from '@vue/test-utils'
import ReportsPage from './reports.vue'

vi.stubGlobal('definePageMeta', vi.fn())
vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))

const fetchDetail = vi.fn()
vi.mock('~/composables/hr', () => ({
  useAttendance: () => ({
    fetchMonthlyAttendanceStats: vi.fn().mockResolvedValue([]),
    fetchEmployeeMonthlyAttendance: fetchDetail
  })
}))

describe('hr/reports.vue attendance detail', () => {
  it('ignores the slower detail of the previously opened employee', async () => {
    const resolvers: Record<string, (rows: unknown[]) => void> = {}
    fetchDetail.mockImplementation((id: string) => new Promise(resolve => { resolvers[id] = resolve }))
    const vm = shallowMount(ReportsPage).vm as any
    await flushPromises()

    vm.viewDetail({ employeeId: 'A', employeeName: '王甲' })
    vm.viewDetail({ employeeId: 'B', employeeName: '李乙' })
    resolvers.B!([{ id: 'att-b' }])
    await flushPromises()
    resolvers.A!([{ id: 'att-a' }])
    await flushPromises()

    expect(vm.selectedEmployee.id).toBe('B')
    expect(vm.employeeAttendances).toEqual([{ id: 'att-b' }])
    expect(vm.isLoadingDetail).toBe(false)
  })
})
