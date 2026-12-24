import { describe, it, expect, beforeEach, vi } from 'vitest'
import { shallowMount, flushPromises } from '@vue/test-utils'
import Page from './leaves.vue'

vi.stubGlobal('definePageMeta', vi.fn())

const fetchList = vi.fn()
vi.mock('~/composables/hr', () => ({
  useLeaveRequests: () => new Proxy({ fetchLeaveRequests: fetchList } as Record<string, unknown>, {
    get: (target, key: string) => target[key] ??= /^is/.test(key)
      ? ref(false)
      : /Count$/.test(key)
        ? ref(100)
        : /^(fetch|apply|review|cancel)/.test(key) ? vi.fn().mockResolvedValue([]) : ref([])
  })
}))

describe('hr/leaves.vue status filter', () => {
  beforeEach(() => {
    vi.stubGlobal('useAuth', () => ({ currentEmployee: ref({ id: 'emp-1' }), checkAuth: vi.fn() }))
  })

  it('returns to page 1 and fetches exactly once', async () => {
    const vm = shallowMount(Page).vm as any
    await flushPromises()
    vm.currentPage = 3
    await flushPromises()
    fetchList.mockClear()

    vm.selectedStatus = 'PENDING'
    await flushPromises()

    expect(vm.currentPage).toBe(1)
    expect(fetchList).toHaveBeenCalledTimes(1)
    expect(fetchList).toHaveBeenCalledWith(expect.objectContaining({ status: 'PENDING', page: 1 }))
  })
})

describe('hr/leaves.vue early return', () => {
  it('previews the days given back, refuses dates outside the leave, and leaves out my own', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-24T04:00:00Z'), toFake: ['Date'] })
    try {
      const vm = shallowMount(Page).vm as any
      await flushPromises()
      const leave = { id: 'l1', employee_id: 'emp-2', start_date: '2026-12-21', end_date: '2026-12-25', days_requested: 5 }
      vm.earlyReturnLeaves = [leave, { ...leave, id: 'mine', employee_id: 'emp-1' }]
      expect(vm.teamLeaves.map((row: { id: string }) => row.id)).toEqual(['l1'])

      vm.openEarlyReturn(leave)
      expect(vm.returnDate).toBe('2026-12-24')
      expect(vm.earlyReturnDays).toEqual({ taken: 3, returned: 2 })
      vm.returnDate = '2026-12-26'
      expect(vm.earlyReturnDays).toBeNull()
      expect(vm.earlyReturnError).toContain('2026-12-21')

      vm.openEarlyReturn({ ...leave, start_date: '2026-12-22', end_date: '2026-12-22', days_requested: 0.5 })
      expect(vm.earlyReturnDays).toEqual({ taken: 0, returned: 0.5 })
    } finally {
      vi.useRealTimers()
    }
  })
})
