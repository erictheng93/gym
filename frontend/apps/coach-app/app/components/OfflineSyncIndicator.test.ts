import { computed, ref, watch } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import OfflineSyncIndicator from './OfflineSyncIndicator.vue'

beforeEach(() => {
  Object.entries({ ref, computed, watch }).forEach(([name, value]) => vi.stubGlobal(name, value))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
})
afterEach(() => vi.unstubAllGlobals())

it('tells the coach which roll call was refused, for whom and why', async () => {
  vi.stubGlobal('useOfflineSync', () => ({
    isOnline: ref(true), isSyncing: ref(false), pendingCount: ref(0), hasPendingRequests: ref(false),
    syncStatusLabel: ref('1 項操作同步失敗'), dismissFailures: vi.fn(), syncPendingRequests: vi.fn(),
    getPendingRequests: vi.fn().mockResolvedValue([]),
    failures: ref([{ id: 'f1', operation: '王小安：標記未到', message: '更正點名請填寫原因' }]),
  }))
  const wrapper = mount(OfflineSyncIndicator, { global: { stubs: { Transition: false } } })
  expect(wrapper.text()).toContain('1 項操作同步失敗')
  await wrapper.get('.sync-button').trigger('click')
  await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toContain('王小安：標記未到：更正點名請填寫原因')
})
