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
  await page.findAll('button').find(b => b.text() === '未到')!.trigger('click')
  await page.get('#correction-reason').setValue('點錯學員')
  await page.get('.sheet form').trigger('submit')
  await flushPromises()
  expect(markAttendance).toHaveBeenLastCalledWith('b1', expect.objectContaining({ attended: false, reason: '點錯學員' }), '小安')
  expect(page.find('.sheet').exists()).toBe(false)
  page.unmount()
})

const row = (id: string, member_name: string, booking_status = 'CONFIRMED') => ({ id, member_name, booking_status })
const lesson = (...bookings: ReturnType<typeof row>[]) =>
  ({ id: 'c1', status: 'SCHEDULED', scheduled_at: '2020-01-01T09:00:00+08:00', duration_minutes: 60, bookings })

async function mountClass(api: Record<string, unknown>) {
  for (const [key, value] of Object.entries({ computed, onBeforeUnmount, onMounted, ref, watch })) vi.stubGlobal(key, value)
  const toast = { success: vi.fn(), error: vi.fn() }
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRoute', () => ({ params: { id: 'c1' } }))
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useToast', () => toast)
  vi.stubGlobal('useCoachClasses', () => api)
  vi.stubGlobal('useOfflineSync', () => ({ pendingCount: ref(0), isSyncing: ref(false), getPendingRequests: async () => [] }))
  const page = mount(ClassPage, { global: { stubs: { NuxtLink: true } } })
  await flushPromises()
  const student = (name: string) => page.get(`[aria-label="${name}"]`)
  const press = async (name: string, label: string) => {
    await student(name).findAll('button').find(b => b.text() === label)!.trigger('click')
    await page.get('.sheet form').trigger('submit')
  }
  return { page, toast, student, press }
}

it('saves each row on its own and keeps a confirmed status when the reload fails', async () => {
  const getClass = vi.fn().mockResolvedValueOnce(lesson(row('b1', '小安'), row('b2', '小美'))).mockResolvedValue(null)
  const finish: ((value: unknown) => void)[] = []
  const markAttendance = vi.fn(() => new Promise(resolve => finish.push(resolve)))
  const { page, student, press } = await mountClass({ getClass, markAttendance })
  await press('小安', '已出席')
  expect(page.find('.sheet').exists()).toBe(false)
  expect(student('小安').text()).toContain('儲存中…')
  expect(student('小安').findAll<HTMLButtonElement>('button').every(b => b.element.disabled)).toBe(true)
  await press('小美', '未到')
  expect(markAttendance).toHaveBeenCalledTimes(2)
  finish[0]!({ success: true, status: 'ATTENDED' })
  await flushPromises()
  expect(student('小安').text()).toMatch(/已出席\s+· 手動點名/)
  expect(student('小美').text()).toContain('儲存中…')
  expect(getClass).toHaveBeenLastCalledWith('c1', true)
  page.unmount()
})

it('gives back the typed note and names the student when a roll call is refused', async () => {
  const getClass = vi.fn().mockResolvedValue(lesson(row('b1', '小安')))
  const { page, toast, press, student } = await mountClass({ getClass, markAttendance: vi.fn().mockResolvedValue({ success: false, message: '點名失敗' }) })
  await student('小安').findAll('button')[0]!.trigger('click')
  await page.get('#attendance-notes').setValue('膝蓋不適')
  await page.get('.sheet form').trigger('submit')
  await flushPromises()
  expect(toast.error).toHaveBeenCalledWith('小安：點名失敗')
  expect(page.get<HTMLTextAreaElement>('#attendance-notes').element.value).toBe('膝蓋不適')
  await page.get('.sheet-actions .btn-secondary').trigger('click')
  await press('小安', '已出席')
  await flushPromises()
  expect(page.find('.sheet').exists()).toBe(false)
  page.unmount()
})

it('shows a queued cancellation as waiting and blocks a second one', async () => {
  const getClass = vi.fn().mockResolvedValue(lesson())
  const cancelClass = vi.fn().mockResolvedValue({ success: true, queued: true })
  const { page } = await mountClass({ getClass, cancelClass })
  const dock = () => page.findAll<HTMLButtonElement>('.dock button').at(-1)!
  await dock().trigger('click')
  await page.get('.sheet form').trigger('submit')
  await flushPromises()
  expect(page.get('.hero .badge').text()).toBe('取消待同步')
  expect(dock().element.disabled).toBe(true)
  expect(getClass).toHaveBeenCalledTimes(1)
  page.unmount()
})
