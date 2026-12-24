import { afterEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { dropPushSubscription, removePushOnLogout, useWebPush } from './useWebPush'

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

it('ignores stale checkSubscription response that resolves after unsubscribe completes', async () => {
  const browserUnsubscribe = vi.fn().mockResolvedValue(true)
  const existingSub = {
    endpoint: 'https://push.example/sub-1',
    unsubscribe: browserUnsubscribe,
  } as unknown as PushSubscription

  let resolveStatus!: (value: { active: boolean }) => void
  const statusPromise = new Promise<{ active: boolean }>((resolve) => {
    resolveStatus = resolve
  })

  const fetch = vi.fn((url: string) => {
    if (url.endsWith('/status')) return statusPromise
    if (url.endsWith('/unsubscribe')) return Promise.resolve({ success: true })
    return Promise.resolve({})
  })

  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() })
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('navigator', {
    serviceWorker: {
      ready: Promise.resolve({
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue(existingSub),
        },
      }),
    },
  })

  // Seed existing active subscription before mounting
  useState('push_subscription').value = existingSub
  useState('push_subscribed').value = true

  let push!: ReturnType<typeof useWebPush>
  const wrapper = mount(defineComponent({
    setup() {
      push = useWebPush('', 'member', fetch as never, {
        getAuthHeader: () => ({ Authorization: 'Bearer tok' }),
        isAuthenticated: { value: true },
      })
      return {}
    },
    template: '<div />',
  }))

  // Wait until onMounted's checkSubscription() has issued POST /status
  await vi.waitFor(() => {
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/status'),
      expect.objectContaining({ method: 'POST' }),
    )
  })

  // User unsubscribes while /status is still in-flight
  expect(await push.unsubscribe()).toBe(true)
  expect(browserUnsubscribe).toHaveBeenCalledOnce()
  expect(push.isSubscribed.value).toBe(false)
  expect(push.subscription.value).toBeNull()

  // Stale /status response finally arrives with active: true — must be ignored
  resolveStatus({ active: true })
  await Promise.resolve()
  await Promise.resolve()

  expect(push.isSubscribed.value).toBe(false)
  expect(push.subscription.value).toBeNull()

  wrapper.unmount()
})

it('does not let a remounted component checkSubscription overwrite an in-flight unsubscribe', async () => {
  const browserUnsubscribe = vi.fn().mockResolvedValue(true)
  const existingSub = {
    endpoint: 'https://push.example/sub-remount',
    unsubscribe: browserUnsubscribe,
  } as unknown as PushSubscription

  let resolveUnsubscribe!: (value: { success: boolean }) => void
  const unsubscribePromise = new Promise<{ success: boolean }>((resolve) => {
    resolveUnsubscribe = resolve
  })

  let resolveStatus!: (value: { active: boolean }) => void
  const statusPromise = new Promise<{ active: boolean }>((resolve) => {
    resolveStatus = resolve
  })

  let statusCallCount = 0
  const fetch = vi.fn((url: string) => {
    if (url.endsWith('/unsubscribe')) return unsubscribePromise
    if (url.endsWith('/status')) {
      statusCallCount++
      return statusCallCount === 1 ? Promise.resolve({ active: true }) : statusPromise
    }
    return Promise.resolve({})
  })

  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() })
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('navigator', {
    serviceWorker: {
      ready: Promise.resolve({
        pushManager: {
          getSubscription: vi.fn().mockResolvedValue(existingSub),
        },
      }),
    },
  })

  const mountPage = () => {
    let api!: ReturnType<typeof useWebPush>
    const wrapper = mount(defineComponent({
      setup() {
        api = useWebPush('', 'member', fetch as never, {
          getAuthHeader: () => ({ Authorization: 'Bearer tok' }),
          isAuthenticated: { value: true },
        })
        return {}
      },
      template: '<div />',
    }))
    return { api, wrapper }
  }

  // 1. Enter settings page: initial check confirms active subscription
  const first = mountPage()
  await vi.waitFor(() => expect(first.api.isSubscribed.value).toBe(true))

  // 2. Click unsubscribe (API still in-flight)
  const pendingUnsub = first.api.unsubscribe()

  // 3. Leave and re-enter settings page while unsubscribe is in-flight
  first.wrapper.unmount()
  const second = mountPage()

  // 4. Unsubscribe finishes -> state must become false
  resolveUnsubscribe({ success: true })
  expect(await pendingUnsub).toBe(true)
  expect(second.api.isSubscribed.value).toBe(false)
  expect(second.api.subscription.value).toBeNull()

  // 5. Even if a stale /status response resolves later, state stays false
  resolveStatus({ active: true })
  await Promise.resolve()
  await Promise.resolve()

  expect(second.api.isSubscribed.value).toBe(false)
  expect(second.api.subscription.value).toBeNull()

  second.wrapper.unmount()
})

it('ignores an older checkSubscription response when a newer checkSubscription finishes first', async () => {
  const existingSub = {
    endpoint: 'https://push.example/sub-stale-check',
    unsubscribe: vi.fn().mockResolvedValue(true),
  } as unknown as PushSubscription

  let resolveFirstStatus!: (value: { active: boolean }) => void
  const firstStatusPromise = new Promise<{ active: boolean }>((resolve) => {
    resolveFirstStatus = resolve
  })

  const getSubscription = vi.fn()
    .mockResolvedValueOnce(existingSub)
    .mockResolvedValueOnce(null)

  const fetch = vi.fn((url: string) => {
    if (url.endsWith('/status')) return firstStatusPromise
    return Promise.resolve({})
  })

  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() })
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('navigator', {
    serviceWorker: {
      ready: Promise.resolve({
        pushManager: { getSubscription },
      }),
    },
  })

  const mountPage = () => {
    let api!: ReturnType<typeof useWebPush>
    const wrapper = mount(defineComponent({
      setup() {
        api = useWebPush('', 'member', fetch as never, {
          getAuthHeader: () => ({ Authorization: 'Bearer tok' }),
          isAuthenticated: { value: true },
        })
        return {}
      },
      template: '<div />',
    }))
    return { api, wrapper }
  }

  // 1. First visit starts /status (still pending)
  const first = mountPage()
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))

  // 2. Leave and re-enter page; second check sees no browser subscription and sets false
  first.wrapper.unmount()
  const second = mountPage()
  await vi.waitFor(() => expect(getSubscription).toHaveBeenCalledTimes(2))
  await Promise.resolve()
  expect(second.api.isSubscribed.value).toBe(false)
  expect(second.api.subscription.value).toBeNull()

  // 3. Stale first /status finally resolves { active: true } — must be discarded
  resolveFirstStatus({ active: true })
  await Promise.resolve()
  await Promise.resolve()

  expect(second.api.isSubscribed.value).toBe(false)
  expect(second.api.subscription.value).toBeNull()

  second.wrapper.unmount()
})

function stubBrowserSubscription(unsubscribe: () => Promise<boolean>) {
  vi.stubGlobal('navigator', { serviceWorker: {
    getRegistration: async () => ({ pushManager: { getSubscription: async () => ({ unsubscribe }) } }),
  } })
}

it('drops the browser subscription on session expiry without calling the API', async () => {
  const unsubscribe = vi.fn().mockResolvedValue(true)
  stubBrowserSubscription(unsubscribe)
  await dropPushSubscription()
  expect(unsubscribe).toHaveBeenCalledOnce()
})

it('unsubscribes the device and tells the server which endpoint on logout', async () => {
  const unsubscribe = vi.fn().mockResolvedValue(true)
  vi.stubGlobal('navigator', { serviceWorker: {
    getRegistration: async () => ({ pushManager: { getSubscription: async () => ({ endpoint: 'https://push.example/1', unsubscribe }) } }),
  } })
  const fetch = vi.fn().mockResolvedValue({ success: true })

  await removePushOnLogout('', 'coach', fetch, { 'X-Coach-Token': 'coach' })

  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledWith('/api/coach/notifications/push/unsubscribe', expect.objectContaining({
    method: 'DELETE', headers: { 'X-Coach-Token': 'coach' }, query: { endpoint: 'https://push.example/1' },
  }))
})

it('never rejects or blocks the expiry redirect', async () => {
  vi.stubGlobal('navigator', {})
  await expect(dropPushSubscription()).resolves.toBeUndefined()
  stubBrowserSubscription(() => Promise.reject(new Error('push service down')))
  await expect(dropPushSubscription()).resolves.toBeUndefined()

  vi.useFakeTimers()
  try {
    stubBrowserSubscription(() => new Promise<boolean>(() => {}))
    const done = vi.fn()
    void dropPushSubscription().then(done)
    await vi.advanceTimersByTimeAsync(999)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
