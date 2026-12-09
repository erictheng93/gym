import { mount } from '@vue/test-utils'
import { computed, onMounted, ref, watch } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import Measurements from './index.vue'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('changes the chart, history and record count together for each period', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-09T04:00:00Z'))
  for (const [key, fn] of Object.entries({ computed, ref, watch, onMounted })) vi.stubGlobal(key, fn)
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useToast', () => ({}))
  vi.stubGlobal('useOfflineSync', () => ({ lastSyncAt: ref(null) }))
  const dates = ['2026-12-08', '2026-12-06', '2026-11-29', '2026-11-14', '2026-10-10', '2026-09-20']
  const fetchMeasurements = vi.fn()
  vi.stubGlobal('useMeasurements', () => ({
    measurements: ref(dates.map((date, weight) => ({ date, weight: 60 + weight, id: date }))),
    isLoading: ref(false), formatDate: (date: string) => date, fetchMeasurements,
  }))

  const wrapper = mount(Measurements, { global: { stubs: {
    NuxtLink: true, AccessibleModal: true, MeasurementChart: { props: ['measurements'], template: '<span class="chart-size">{{ measurements.length }}</span>' },
  } } })
  try {
    expect(fetchMeasurements).toHaveBeenCalledWith({ start_date: '2026-09-11', end_date: '2026-12-09' })
    for (const [days, count] of [[7, 2], [30, 4], [90, 6]] as const) {
      await wrapper.findAll('.segmented button').find(button => button.text() === days + ' 天')!.trigger('click')
      expect(wrapper.get('.lede').text()).toContain(count + ' 筆記錄')
      expect(wrapper.get('.chart-size').text()).toBe(String(count))
      expect(wrapper.findAll('.hist-date').map(row => row.text())).toEqual(dates.slice(0, count))
    }
  } finally {
    wrapper.unmount()
  }
})
