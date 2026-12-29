import { flushPromises, mount } from '@vue/test-utils'
import { computed, onMounted, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import Classes from './index.vue'

const manager = ref(false)
const fetchPendingLessons = vi.fn()
vi.stubGlobal('useClasses', () => ({ fetchPendingLessons }))
vi.stubGlobal('definePageMeta', vi.fn())
vi.stubGlobal('computed', computed)
vi.stubGlobal('onMounted', onMounted)
vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
vi.mock('~/composables/useStoreManager', () => ({ useStoreManager: () => ({ isStoreManager: manager }) }))
vi.mock('~/composables/useClasses', async importOriginal => ({
  ...await importOriginal<typeof import('~/composables/useClasses')>(),
  useClasses: () => ({ allClasses: ref([]), isLoading: ref(false), fetchClasses: vi.fn(), fetchPendingLessons })
}))

it('skips the queue for front desk and links each unresolved lesson for managers', async () => {
  const row = { branchName: '信義店', coachName: '林教練', sessionDate: '2027-01-02', startTime: '09:00', endTime: '10:00' }
  fetchPendingLessons.mockResolvedValue([{ ...row, id: 'a', type: 'GROUP', title: '瑜珈', classId: 'c1' },
    { ...row, id: 'b', type: 'PT', title: '教練課', memberName: '陳小明' }])
  const page = mount(Classes, { global: { stubs: { NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } })
  await flushPromises()
  expect(fetchPendingLessons).not.toHaveBeenCalled()
  manager.value = true
  await flushPromises()
  for (const label of ['待處理課程', '2 堂', '信義店', '林教練', '2027-01-02']) expect(page.text()).toContain(label)
  expect(page.get('a[href="/classes/c1"]').text()).toContain('瑜珈')
  expect(page.get('a[href="/pt"]').text()).toContain('陳小明')
})
