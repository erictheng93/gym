import { flushPromises, mount, enableAutoUnmount } from '@vue/test-utils'
import { computed, onMounted, onBeforeUnmount, ref, watch, nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useCoachDay } from '~/composables/useCoachClasses'
import Schedule from './index.vue'

vi.mock('qrcode', () => ({ default: { toDataURL: async (token: string) => 'data:' + token } }))
enableAutoUnmount(afterEach)

const date = '2030-01-01'
const lesson = { groupId: 'group', groupSize: 2, groupCount: 2, sessionDate: date, startTime: '09:00:00', branchName: '主店', status: 'BOOKED' }
const first = { ...lesson, id: 's1', memberId: 'a', memberName: '小安' }
const second = { ...lesson, id: 's2', memberId: 'b', memberName: '小美' }
const fetch = vi.fn()
const success = vi.fn()
let rows = [first, second]

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2029-12-31T10:00:00+08:00'))
  for (const [key, fn] of Object.entries({ computed, onMounted, onBeforeUnmount, ref, watch, nextTick })) vi.stubGlobal(key, fn)
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('onBeforeRouteLeave', vi.fn())
  vi.stubGlobal('useRoute', () => ({ query: { date, pt: second.id } }))
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useCoachAuth', () => ({ getAuthHeader: () => ({}) }))
  vi.stubGlobal('useSessionFetch', () => fetch)
  vi.stubGlobal('useToast', () => ({ success, error: vi.fn() }))
  vi.stubGlobal('useCoachClasses', () => ({ schedule: ref({ classes: [] }), loading: ref(false), isOnline: ref(true), getSchedule: vi.fn() }))
  vi.stubGlobal('useStudents', () => ({
    fetchStudents: vi.fn(), students: ref([{ id: 'a', full_name: '小安' }, { id: 'b', full_name: '小美' }]),
  }))
  rows = [first, second]
  fetch.mockImplementation(async (url: string) => {
    if (url.endsWith('/classes')) return { success: true, data: [], meta: { total: 0 } }
    if (url.endsWith('/qr-token')) return { data: { token: url, expiresAt: new Date(Date.now() + 30000).toISOString() } }
    return { data: rows }
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); vi.useRealTimers() })

async function calendar() {
  const page = mount(Schedule, { global: { stubs: {
    teleport: true, AppModal: { template: '<div><slot name="header" /><slot /></div>' },
  } } })
  await flushPromises()
  return page
}

it('counts a small group once on the daily class list and links to its roster', async () => {
  vi.stubGlobal('useOfflineSync', () => ({ isOnline: ref(true), setCache: vi.fn() }))
  const day = useCoachDay()
  await day.loadDay(date)
  expect(day.total.value).toBe(1)
  expect(day.sessions.value).toMatchObject([{ class_name: '一對二・2／2 人', students: '小安、小美', path: '/schedule?date=2030-01-01&pt=s1' }])
})

it('opens one lesson via the second seat, with one QR and independent roll calls', async () => {
  const page = await calendar()
  expect(page.findAll('.pt-detail')).toHaveLength(1)
  const detail = page.get('.pt-detail[open]')
  expect(detail.get('summary').text()).toContain('一對二・2／2 人')
  expect(detail.get('summary').text()).toContain('小安、小美')
  expect(page.get('.metric').text()).toBe('1')
  expect(page.get('.day:has(details) .day__n').text()).toBe('1 堂課')
  expect(detail.findAll('button').filter(b => b.text() === '顯示簽到 QR')).toHaveLength(1)
  const seats = detail.findAll('.pt-seat')
  expect(seats).toHaveLength(2)
  await seats[1]!.findAll('button').find(b => b.text() === '已到')!.trigger('click')
  expect(fetch).toHaveBeenCalledWith('/api/coach/pt/sessions/s2/attendance', expect.objectContaining({ body: { attended: true } }))
})

it('keeps a group QR open after a scan and switches to a still-booked seat until everyone checks in', async () => {
  const page = await calendar()
  await page.get('.pt-detail .btn-primary').trigger('click')
  await flushPromises()
  expect(page.get('.qr-card img').attributes('src')).toContain('/s1/qr-token')
  rows = [{ ...first, status: 'COMPLETED' }, second]
  await vi.advanceTimersByTimeAsync(5000)
  await flushPromises()
  expect(page.get('.qr-card').text()).toContain('小安 已簽到')
  expect(page.get('.qr-card img').attributes('src')).toContain('/s2/qr-token')
  expect(page.get('.pt-detail summary').text()).toContain('待上課')
  rows = rows.map(s => ({ ...s, status: 'COMPLETED' }))
  await vi.advanceTimersByTimeAsync(5000)
  expect(page.find('.qr-card').exists()).toBe(false)
  expect(page.get('.pt-detail summary').text()).toContain('已完成')
  expect(success).toHaveBeenCalledWith(expect.stringContaining('小美'))
})

it('adds a new student to the existing group before it starts, excluding current attendees', async () => {
  rows = [{ ...first, groupCount: 1 }]
  const page = await calendar()
  await page.findAll('button').find(b => b.text() === '補加夥伴')!.trigger('click')
  await flushPromises()
  expect(page.get('.pt-partners').text()).not.toContain('小安')
  await page.get('.pt-partners input[type="checkbox"]').setValue(true)
  await page.findAll('button').find(b => b.text() === '確認補加')!.trigger('click')
  expect(fetch).toHaveBeenCalledWith('/api/coach/pt/sessions', expect.objectContaining({
    body: expect.objectContaining({ memberId: 'b', groupId: 'group', groupSize: 2, sessionDate: date, startTime: '09:00' }),
  }))
})

it('defaults to one student and requires a fresh preview for the whole lesson and following weeks', async () => {
  const page = await calendar()
  await page.get('.pt-seat .btn-danger').trigger('click')
  expect(page.get<HTMLInputElement>('.cancel-scope input').element.checked).toBe(true)
  let finish!: (v: unknown) => void
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await page.findAll('.cancel-scope input')[1]!.setValue()
  const confirm = page.get<HTMLButtonElement>('.cancel-actions .btn-danger')
  expect(confirm.element.disabled).toBe(true)
  expect(fetch).toHaveBeenLastCalledWith('/api/coach/pt/sessions/s1/cancel', expect.objectContaining({
    body: expect.objectContaining({ wholeGroup: true, preview: true, following: false }),
  }))
  finish({ data: { dates: [date], affected: 2 } })
  await flushPromises()
  expect(page.get('.cancel-preview').text()).toContain('1 堂')
  expect(page.get('.cancel-preview').text()).toContain('2 人')
  expect(confirm.element.disabled).toBe(false)
  fetch.mockResolvedValueOnce({ data: { dates: [date, '2030-01-08'], affected: 4 } })
  await page.get('.cancel-following input[value="true"]').setValue()
  await flushPromises()
  expect(confirm.text()).toContain('2 堂')
  expect(page.get('.cancel-preview').text()).toContain('4 人次')
  fetch.mockResolvedValueOnce({ data: { dates: [date, '2030-01-08'], affected: 4 } })
  await confirm.trigger('click')
  expect(fetch).toHaveBeenCalledWith('/api/coach/pt/sessions/s1/cancel', expect.objectContaining({
    body: { reason: '', wholeGroup: true, preview: false, following: true },
  }))
})

it('shows a partner scan even when the student whose token was issued has not scanned yet', async () => {
  const page = await calendar()
  await page.get('.pt-detail .btn-primary').trigger('click')
  await flushPromises()
  rows = [first, { ...second, status: 'COMPLETED' }]
  await vi.advanceTimersByTimeAsync(5000)
  await flushPromises()
  expect(page.get('.qr-card').text()).toContain('小美 已簽到')
  expect(page.get('.qr-card img').attributes('src')).toContain('/s1/qr-token')
  expect(page.get('.pt-detail summary').text()).toContain('待上課')
})

it('resets whole-group cancellation to one student when opening another lesson', async () => {
  rows.push({ ...first, id: 's3', groupId: 'other', startTime: '11:00:00', groupCount: 1 })
  const page = await calendar()
  await page.get('.pt-seat .btn-danger').trigger('click')
  fetch.mockResolvedValueOnce({ data: { dates: [date], affected: 2 } })
  await page.get('.cancel-scope input[value="true"]').setValue()
  await flushPromises()
  await page.get('.cancel-actions .btn-secondary').trigger('click')
  await page.findAll('.pt-seat .btn-danger').at(-1)!.trigger('click')
  expect(page.get<HTMLInputElement>('.cancel-scope input[value="false"]').element.checked).toBe(true)
  fetch.mockResolvedValueOnce({ data: { dates: [date], affected: 1 } })
  await page.get('.cancel-actions .btn-danger').trigger('click')
  expect(fetch).toHaveBeenCalledWith('/api/coach/pt/sessions/s3/cancel', expect.objectContaining({
    body: { reason: '', wholeGroup: false, preview: false, following: false },
  }))
})

it('ignores a late whole-group preview when only the selected student should be cancelled', async () => {
  const page = await calendar()
  await page.findAll('.pt-seat .btn-danger')[1]!.trigger('click')
  let finish!: (v: unknown) => void
  fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const [seat, group] = page.findAll('.cancel-scope input')
  await group!.setValue()
  await seat!.setValue()
  finish({ data: { dates: [date], affected: 2 } })
  await flushPromises()
  expect(page.find('.cancel-preview').exists()).toBe(false)
  fetch.mockResolvedValueOnce({ data: { dates: [date], affected: 1 } })
  await page.get('.cancel-actions .btn-danger').trigger('click')
  expect(fetch).toHaveBeenCalledWith('/api/coach/pt/sessions/s2/cancel', expect.objectContaining({
    body: { reason: '', wholeGroup: false, preview: false, following: false },
  }))
})

it('keeps cancelled seats out of the active roster and uses the remaining booking for attendance', async () => {
  rows = [{ ...first, status: 'CANCELLED', groupCount: 1 }, { ...second, groupCount: 1 }]
  const page = await calendar()
  const summary = page.get('.pt-detail summary').text()
  expect(summary).toContain('一對二・1／2 人')
  expect(summary).not.toContain('小安')
  expect(page.get('.pt-seat').find('button').exists()).toBe(false)
  await page.get('.pt-detail .btn-primary').trigger('click')
  await flushPromises()
  expect(page.get('.qr-card img').attributes('src')).toContain('/s2/qr-token')
})

it('never offers extra seats after the whole group has been cancelled', async () => {
  rows = [{ ...first, status: 'CANCELLED', groupCount: 0 }]
  const page = await calendar()
  expect(page.get('.pt-detail').text()).toContain('已取消')
  expect(page.get('.pt-detail').find('button').exists()).toBe(false)
})

it('asks for a reason before correcting a roll call and keeps it when saving fails', async () => {
  rows = [{ ...first, status: 'COMPLETED' }, second]
  const page = await calendar()
  const attendanceCalls = () => fetch.mock.calls.filter(([url]) => String(url).endsWith('/attendance'))
  await page.findAll('button').find(b => b.text() === '更正為未到')!.trigger('click')
  const form = page.get('form.correction')
  expect(form.text()).toContain('小安')
  await form.trigger('submit')
  expect(attendanceCalls()).toHaveLength(0)
  await form.get('input').setValue(' 點錯人 ')
  fetch.mockRejectedValueOnce(new Error('offline'))
  await form.trigger('submit')
  await flushPromises()
  expect(form.get<HTMLInputElement>('input').element.value).toBe(' 點錯人 ')
  await form.trigger('submit')
  await flushPromises()
  expect(attendanceCalls().at(-1)).toEqual(['/api/coach/pt/sessions/s1/attendance',
    expect.objectContaining({ body: { attended: false, reason: '點錯人' } })])
  expect(page.find('form.correction').exists()).toBe(false)
})

it('offers a lesson record per attended student once the lesson has started', async () => {
  rows = [{ ...first, status: 'COMPLETED' }, { ...second, status: 'NO_SHOW' }]
  expect((await calendar()).text()).not.toContain('執課紀錄')
  vi.setSystemTime(new Date(date + 'T09:30:00+08:00'))
  const page = await calendar()
  const buttons = page.findAll('button').filter(b => b.text() === '執課紀錄')
  expect(buttons).toHaveLength(1)
  await buttons[0]!.trigger('click')
  await flushPromises()
  expect(fetch).toHaveBeenLastCalledWith('/api/coach/pt/sessions/s1/record', expect.anything())
})

it('reloads after a refused roll call, so a student who scanned meanwhile can be corrected', async () => {
  const page = await calendar()
  const seat = () => page.findAll('.pt-seat')[1]!
  rows = [first, { ...second, status: 'COMPLETED' }]
  fetch.mockRejectedValueOnce({ data: { error: '更正點名請填寫原因' } })
  await seat().findAll('button').find(b => b.text() === '未到')!.trigger('click')
  await flushPromises()
  expect(seat().text()).toContain('更正為未到')
})

it('lets each booked student sign on their own seat, only while online', async () => {
  const isOnline = ref(true)
  vi.stubGlobal('useCoachClasses', () => ({ schedule: ref({ classes: [] }), loading: ref(false), isOnline, getSchedule: vi.fn() }))
  rows = [first, { ...second, status: 'COMPLETED', attendanceMethod: 'SIGNATURE' } as typeof second]
  const page = await calendar()
  const seats = page.findAll('.pt-seat')
  const sign = () => seats.map(seat => seat.findAll<HTMLButtonElement>('button').find(b => b.text() === '學員簽名'))
  expect(sign()[1]).toBeUndefined()
  expect(seats[1]!.text()).toContain('已完成 · 簽名')
  await sign()[0]!.trigger('click')
  expect(page.get('.sign__name').text()).toBe('小安')
  isOnline.value = false
  await nextTick()
  expect(sign()[0]!.element.disabled).toBe(true)
})

it('shows the new status after a signature', async () => {
  const page = await calendar()
  await page.findAll('button').find(b => b.text() === '學員簽名')!.trigger('click')
  rows = [{ ...first, status: 'COMPLETED' }, second]
  await page.getComponent({ name: 'PtSignature' }).vm.$emit('close', true)
  await flushPromises()
  expect(page.find('.sign').exists()).toBe(false)
  expect(page.findAll('.seat-status')[0]!.text()).toContain('已完成')
})

it('labels a one-to-one lesson with how it was checked in', async () => {
  rows = [{ ...second, groupId: null, groupSize: 1, status: 'COMPLETED', attendanceMethod: 'SIGNATURE' } as unknown as typeof second]
  expect((await calendar()).get('.pt-detail summary').text()).toContain('簽名')
})

it('keeps the week on screen and saves one seat at a time while a roll call is in flight', async () => {
  const page = await calendar()
  const seats = () => page.findAll('.pt-seat')
  let save!: (v: unknown) => void
  fetch.mockReturnValueOnce(new Promise(resolve => { save = resolve }))
  await seats()[0]!.findAll('button').find(b => b.text() === '已到')!.trigger('click')
  expect(seats()[0]!.text()).toContain('儲存中…')
  expect(seats()[1]!.findAll<HTMLButtonElement>('button').find(b => b.text() === '已到')!.element.disabled).toBe(false)
  fetch.mockReturnValueOnce(new Promise(() => {})) // the reload never answers
  save({ data: { status: 'COMPLETED', attendanceMethod: 'MANUAL' } })
  await flushPromises()
  expect(seats()[0]!.text()).toContain('已完成 · 手動')
  expect(page.text()).not.toContain('載入行事曆中')
  expect(page.text()).not.toContain('載入教練課中')
})
