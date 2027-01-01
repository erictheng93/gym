import { describe, it, expect, vi } from 'vitest'
import { shallowMount, flushPromises } from '@vue/test-utils'
import { useFetch } from '~/composables/core/useFetch'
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

  it('does not call a failed detail load an empty month', async () => {
    fetchDetail.mockRejectedValueOnce(new Error('離線'))
    vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
    const wrapper = shallowMount(ReportsPage, { global: { stubs: { AppModal: { template: '<div><slot /></div>' } } } })
    await (wrapper.vm as any).viewDetail({ employeeId: 'A', employeeName: '王甲' })
    await flushPromises()
    expect(wrapper.text()).toContain('無法載入考勤明細')
    expect(wrapper.text()).not.toContain('此月份無考勤紀錄')
  })

  it('opens the correction under its punch, and sends the time as Taipei time', async () => {
    const punch = { check_in: '2026-12-22T01:00:00.000Z', check_out: '2026-12-22T10:00:00.000Z', attendance_date: '2026-12-22', attendance_status: 'PRESENT' }
    fetchDetail.mockResolvedValue([{ id: 'att-1', ...punch }, { id: 'att-2', ...punch, check_out: null }])
    vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'admin', employeeId: 'boss' }) }))
    const apiFetch = vi.mocked(useFetch().apiFetch).mockResolvedValue({ data: {} } as any)
    const wrapper = shallowMount(ReportsPage, { attachTo: document.body, global: { stubs: { AppModal: { template: '<div><slot /></div>' } } } })
    await (wrapper.vm as any).viewDetail({ employeeId: 'A', employeeName: '王甲' })
    await flushPromises()

    expect(wrapper.findAll('.act button')).toHaveLength(1) // an open punch has nothing to correct
    await wrapper.get('#edit-att-1').trigger('click')
    const input = wrapper.get<HTMLInputElement>('.edit-row input')
    expect(input.element.value).toBe('2026-12-22T18:00')
    await input.setValue('2026-12-22T16:00')
    await wrapper.get('form.edit-form').trigger('submit')
    await flushPromises()

    expect(apiFetch).toHaveBeenCalledWith('/attendances/att-1', { method: 'PATCH', body: { corrected_check_out: '2026-12-22T16:00:00+08:00' } })
    expect(wrapper.find('.edit-row').exists()).toBe(false)
    expect(document.activeElement?.id).toBe('edit-att-1')
    wrapper.unmount()
  })
})
