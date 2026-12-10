import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import Notifications from './notifications.vue'

afterEach(() => vi.unstubAllGlobals())

it('explains that the venue sets both reminder times', () => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useToast', () => ({}))
  vi.stubGlobal('usePushNotifications', () => ({}))
  vi.stubGlobal('useNotificationPreferences', () => ({
    preferences: {}, availableChannels: {}, fetchPreferences: vi.fn(), fetchChannelDetails: vi.fn(),
  }))
  const page = mount(Notifications, { global: { stubs: { NuxtLink: true } } })
  expect(page.text()).toContain('會籍即將到期時提醒（提醒時間依場館設定）')
  expect(page.text()).toContain('課程開始前提醒（提醒時間依場館設定）')
  expect(page.text()).not.toContain('7 天、3 天、1 天')
  page.unmount()
})
