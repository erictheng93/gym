import { mount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Notifications from './notifications.vue'

afterEach(() => vi.unstubAllGlobals())

function stubCommonGlobals(overrides: Record<string, unknown> = {}) {
  const fetchHistory = vi.fn()
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useToast', () => ({ addToast: vi.fn() }))
  vi.stubGlobal('usePushNotifications', () => ({}))
  vi.stubGlobal('useNotificationPreferences', () => ({
    preferences: ref({}),
    availableChannels: ref({}),
    channelDetails: ref(null),
    history: ref([]),
    isLoading: ref(false),
    isHistoryLoading: ref(false),
    historyError: ref<string | null>(null),
    hasMoreHistory: ref(false),
    fetchPreferences: vi.fn(),
    fetchChannelDetails: vi.fn(),
    fetchHistory,
    loadMoreHistory: vi.fn(),
    updatePreferences: vi.fn(),
    togglePreference: vi.fn(),
    getChannelLabel: (c: string) => c,
    getNotificationTypeLabel: (t: string) => t,
    ...overrides,
  }))
  return { fetchHistory }
}

describe('profile/notifications.vue', () => {
  it('explains that the venue sets both reminder times', () => {
    stubCommonGlobals()
    const page = mount(Notifications, { global: { stubs: { NuxtLink: true } } })
    expect(page.text()).toContain('會籍即將到期或套票可退費期限將屆時提醒（提醒時間依場館設定）')
    expect(page.text()).toContain('課程開始前提醒（提醒時間依場館設定）')
    expect(page.text()).not.toContain('7 天、3 天、1 天')
    page.unmount()
  })

  it('shows loading state while history is fetching instead of empty state', async () => {
    stubCommonGlobals({ isHistoryLoading: ref(true), history: ref([]) })
    const page = mount(Notifications, { global: { stubs: { NuxtLink: true } } })
    await page.findAll('.tabs button')[1]!.trigger('click')
    await flushPromises()

    expect(page.text()).toContain('載入中...')
    expect(page.text()).not.toContain('尚無通知紀錄')
    page.unmount()
  })

  it('shows error state with retry button when history fetch fails', async () => {
    const { fetchHistory } = stubCommonGlobals({
      historyError: ref('無法載入通知紀錄，請稍後再試'),
      history: ref([]),
    })
    const page = mount(Notifications, { global: { stubs: { NuxtLink: true } } })
    await page.findAll('.tabs button')[1]!.trigger('click')
    await flushPromises()

    expect(page.text()).toContain('載入失敗')
    expect(page.text()).toContain('無法載入通知紀錄，請稍後再試')
    expect(page.text()).not.toContain('尚無通知紀錄')

    fetchHistory.mockClear()
    await page.find('.error-state button').trigger('click')
    expect(fetchHistory).toHaveBeenCalledOnce()
    page.unmount()
  })

  it('renders localized 已讀 / 未讀 badges for notification history items', async () => {
    stubCommonGlobals({
      history: ref([
        {
          id: 'n1',
          notification_type: 'booking_confirmation',
          title: '預約成功',
          body: '已預約瑜珈課',
          successful_channel: null,
          overall_status: 'read',
          sent_at: '2026-01-01T10:00:00Z',
          reference_type: null,
          reference_id: null,
          date_created: '2026-01-01T10:00:00Z',
        },
        {
          id: 'n2',
          notification_type: 'booking_reminder_24h',
          title: '上課提醒',
          body: '明天有課',
          successful_channel: null,
          overall_status: 'unread',
          sent_at: '2026-01-02T10:00:00Z',
          reference_type: null,
          reference_id: null,
          date_created: '2026-01-02T10:00:00Z',
        },
      ]),
    })
    const page = mount(Notifications, { global: { stubs: { NuxtLink: true } } })
    await page.findAll('.tabs button')[1]!.trigger('click')
    await flushPromises()

    const badges = page.findAll('.history-item .badge').map(b => b.text())
    expect(badges).toEqual(['已讀', '未讀'])
    page.unmount()
  })

  it('keeps existing history and shows inline error when loading next page fails', async () => {
    const history = ref([
      {
        id: 'n1',
        notification_type: 'booking_confirmation',
        title: '第一頁通知',
        body: '已載入的歷史紀錄',
        successful_channel: null,
        overall_status: 'read',
        sent_at: '2026-01-01T10:00:00Z',
        reference_type: null,
        reference_id: null,
        date_created: '2026-01-01T10:00:00Z',
      },
    ])
    const historyError = ref<string | null>(null)
    const isHistoryLoading = ref(false)
    const loadMoreHistory = vi.fn().mockImplementation(async () => {
      historyError.value = '載入更多通知失敗，請稍後再試'
    })

    stubCommonGlobals({
      history,
      historyError,
      isHistoryLoading,
      hasMoreHistory: ref(true),
      loadMoreHistory,
    })

    const page = mount(Notifications, { global: { stubs: { NuxtLink: true } } })
    await page.findAll('.tabs button')[1]!.trigger('click')
    await flushPromises()

    expect(page.text()).toContain('第一頁通知')
    expect(page.find('.history-error').exists()).toBe(false)

    const loadMoreButton = page.find('.history-list button')
    await loadMoreButton.trigger('click')
    await flushPromises()

    expect(loadMoreHistory).toHaveBeenCalledTimes(1)
    expect(page.text()).toContain('第一頁通知')
    expect(page.find('.history-error').text()).toBe('載入更多通知失敗，請稍後再試')
    expect(loadMoreButton.attributes('disabled')).toBeUndefined()

    await loadMoreButton.trigger('click')
    await flushPromises()
    expect(loadMoreHistory).toHaveBeenCalledTimes(2)
    page.unmount()
  })
})

it('links a group invitation to the member preview', async () => {
  const id = '00000000-0000-4000-8000-000000000100'
  stubCommonGlobals({ history: ref([{ id: 'n', notification_type: 'pt_invited', reference_type: 'pt_group',
    reference_id: id, overall_status: 'unread' }]) })
  const page = mount(Notifications, { global: { stubs: { NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } })
  await page.findAll('.tabs button')[1]!.trigger('click')
  expect(page.get('a[href="/bookings?join=' + id + '"]').text()).toContain('查看邀請')
  page.unmount()
})
