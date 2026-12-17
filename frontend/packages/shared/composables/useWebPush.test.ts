import { afterEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { useWebPush } from './useWebPush'

afterEach(() => vi.unstubAllGlobals())

it('disables push on mount when only the Notification API is unavailable', async () => {
  vi.stubGlobal('Notification', undefined)
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('navigator', { serviceWorker: {} })

  // Pre-seed optimistic state so the test fails if onMounted does not run checkSupport()
  useState('push_supported').value = true
  useState('push_permission').value = 'granted'

  const fetch = vi.fn()
  let push!: ReturnType<typeof useWebPush>
  const wrapper = mount(defineComponent({
    setup() {
      push = useWebPush('', 'member', fetch, {
        getAuthHeader: () => ({}),
        isAuthenticated: { value: true },
      })
      return {}
    },
    template: '<div />',
  }))

  expect(push.isSupported.value).toBe(false)
  expect(push.permission.value).toBe('default')
  expect(await push.subscribe()).toBe(false)
  expect(push.errorMessage.value).toBe('此瀏覽器不支援推播通知。')
  expect(fetch).not.toHaveBeenCalled()

  wrapper.unmount()
})
