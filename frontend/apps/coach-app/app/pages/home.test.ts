import { flushPromises, mount } from '@vue/test-utils'
import { computed, onMounted, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import Home from './index.vue'

const load = vi.fn()
vi.mock('~/composables/useCoachAttendance', () => ({ useCoachAttendance: () => ({ record: { value: null }, load }) }))
vi.mock('../composables/useCoachClasses', () => ({ useCoachDay: () => ({
  sessions: { value: [] }, loading: false, loadDay: vi.fn(), loadError: '',
}) }))
afterEach(() => vi.unstubAllGlobals())

it('does not pass off a failed punch status as "not clocked in"', async () => {
  for (const [key, value] of Object.entries({ computed, onMounted, ref })) vi.stubGlobal(key, value)
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  vi.stubGlobal('useCoachAuth', () => ({ displayName: ref('教練'), branchName: ref(''), studentCount: ref(0) }))
  vi.stubGlobal('useOfflineSync', () => ({ isOnline: ref(true) }))
  vi.stubGlobal('useStudents', () => ({ students: ref([]), fetchStudents: async () => {} }))
  load.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
  const page = mount(Home, { global: { stubs: { NuxtLink: true } } })
  await flushPromises()
  const punch = () => page.get('.punch')
  expect(punch().text()).toContain('無法取得打卡狀態')
  expect(punch().findAll('button').map(b => b.text())).toEqual(['重試'])
  await punch().get('button').trigger('click')
  await flushPromises()
  expect(punch().text()).toContain('尚未上班')
  expect(punch().get('button').text()).toBe('上班打卡')
})
