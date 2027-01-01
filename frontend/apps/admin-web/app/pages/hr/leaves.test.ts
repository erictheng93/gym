import { describe, it, expect, beforeEach, vi } from 'vitest'
import { shallowMount, flushPromises } from '@vue/test-utils'
import Page from './leaves.vue'
import { ApiError } from '~/composables/core/useFetch'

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

beforeEach(() => {
  vi.stubGlobal('useAuth', () => ({ currentEmployee: ref({ id: 'emp-1' }), checkAuth: vi.fn() }))
})

describe('hr/leaves.vue status filter', () => {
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

describe('hr/leaves.vue approval', () => {
  it('lets the next row be reviewed while the first is in flight, and drops a row only once confirmed', async () => {
    vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
    const vm = shallowMount(Page).vm as any
    await flushPromises()
    const rows = [{ id: 'l1', employee_id: 'emp-2' }, { id: 'l2', employee_id: 'emp-3' }]
    vm.pendingApprovals = rows
    let approve!: (value: unknown) => void
    vm.reviewLeave.mockReturnValueOnce(new Promise(resolve => { approve = resolve })).mockRejectedValueOnce(new Error('已處理'))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    vm.openReviewModal(rows[0], 'APPROVE')
    const first = vm.submitReview()
    expect(vm.showReviewModal).toBe(false)
    expect(vm.reviewingIds.has('l1')).toBe(true)
    expect(vm.pendingApprovals).toHaveLength(2)

    vm.openReviewModal(rows[1], 'REJECT')
    vm.reviewNotes = '人手不足'
    await vm.submitReview()
    expect(vm.reviewingIds.has('l2')).toBe(false)
    vm.openReviewModal(rows[1], 'REJECT')
    expect(vm.reviewNotes).toBe('人手不足')

    approve({})
    await first
    expect(vm.pendingApprovals.map((row: { id: string }) => row.id)).toEqual(['l2'])
  })
  it('reloads the list when the server refuses, but not when the network fails', async () => {
    vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const vm = shallowMount(Page).vm as any
    await flushPromises()
    fetchList.mockClear()
    vm.reviewLeave.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new ApiError('已處理', 409))

    vm.openReviewModal({ id: 'l1' }, 'APPROVE')
    await vm.submitReview()
    expect(fetchList).not.toHaveBeenCalled()
    vm.openReviewModal({ id: 'l1' }, 'APPROVE')
    await vm.submitReview()
    expect(fetchList).toHaveBeenCalledTimes(1)
  })
})
