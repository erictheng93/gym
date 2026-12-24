import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import Profile from './index.vue'

afterEach(() => vi.unstubAllGlobals())

it('opens the edit form only once the profile has loaded, already filled in', async () => {
  const profile = ref<Record<string, unknown> | null>(null)
  for (const [name, value] of Object.entries({ computed, onMounted, reactive, ref, watch, definePageMeta: vi.fn() })) vi.stubGlobal(name, value)
  vi.stubGlobal('useMemberAuth', () => ({ member: ref({ id: 'm', full_name: '趙小明' }), logout: vi.fn() }))
  vi.stubGlobal('useToast', () => ({}))
  vi.stubGlobal('useApiError', () => ({ handleError: vi.fn() }))
  vi.stubGlobal('useTheme', () => ({ themeMode: ref('system'), setTheme: vi.fn() }))
  vi.stubGlobal('useMemberProfile', () => ({ profile, isLoading: ref(false), fetchProfile: vi.fn(), updateProfile: vi.fn() }))
  const page = mount(Profile, { shallow: true })
  const edit = () => page.findAll('button').find(b => b.text() === '編輯')!
  await edit().trigger('click')
  expect(page.find('#edit-name').exists()).toBe(false)

  profile.value = { full_name: '趙小明' }
  await flushPromises()
  await edit().trigger('click')
  expect(page.get<HTMLInputElement>('#edit-name').element.value).toBe('趙小明')
  page.unmount()
})
