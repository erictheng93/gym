import { flushPromises, mount } from '@vue/test-utils'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import ClassPage from './[id].vue'

afterEach(() => vi.unstubAllGlobals())

it('asks for a reason once a refused roll call shows the student had already checked in', async () => {
  const detail = (booking_status: string) => ({ id: 'c1', status: 'SCHEDULED', scheduled_at: '2020-01-01T09:00:00+08:00', duration_minutes: 60,
    bookings: [{ id: 'b1', member_name: '小安', booking_status }] })
  const getClass = vi.fn().mockResolvedValueOnce(detail('CONFIRMED')).mockResolvedValue(detail('ATTENDED'))
  const markAttendance = vi.fn().mockResolvedValueOnce({ success: false, message: '更正點名請填寫原因' }).mockResolvedValue({ success: true })
  for (const [key, value] of Object.entries({ computed, onBeforeUnmount, onMounted, ref, watch })) vi.stubGlobal(key, value)
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRoute', () => ({ params: { id: 'c1' } }))
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  vi.stubGlobal('useCoachClasses', () => ({ getClass, markAttendance }))
  vi.stubGlobal('useOfflineSync', () => ({ pendingCount: ref(0), isSyncing: ref(false), getPendingRequests: async () => [] }))
  const page = mount(ClassPage, { global: { stubs: { NuxtLink: true } } })
  await flushPromises()
  await page.findAll('button').find(b => b.text() === '未到')!.trigger('click')
  expect(page.find('#correction-reason').exists()).toBe(false)
  await page.get('.sheet form').trigger('submit')
  await flushPromises()
  await page.get('#correction-reason').setValue('點錯學員')
  await page.get('.sheet form').trigger('submit')
  await flushPromises()
  expect(markAttendance).toHaveBeenLastCalledWith('b1', expect.objectContaining({ attended: false, reason: '點錯學員' }), '小安')
  expect(page.find('.sheet').exists()).toBe(false)
  page.unmount()
})
