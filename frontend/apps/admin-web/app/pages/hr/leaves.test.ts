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
