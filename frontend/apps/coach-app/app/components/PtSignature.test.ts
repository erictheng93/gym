import { flushPromises, mount, enableAutoUnmount } from '@vue/test-utils'
import { computed, ref, watch } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CoachPtSession } from '~/composables/useCoachPt'
import PtSignature from './PtSignature.vue'

enableAutoUnmount(afterEach)

const session = { id: 's1', memberId: 'a', memberName: '小安', branchName: '主店', sessionDate: '2030-01-01', startTime: '09:00:00',
  endTime: '10:00:00', status: 'BOOKED', groupId: null, groupSize: 1, groupCount: 1, attendanceCorrectedAt: null, attendanceMethod: null } as CoachPtSession
const fetch = vi.fn()
const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }

beforeEach(() => {
  for (const [key, fn] of Object.entries({ computed, ref, watch })) vi.stubGlobal(key, fn)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useCoachAuth', () => ({ getAuthHeader: () => ({}), displayName: ref('林教練') }))
  vi.stubGlobal('useSessionFetch', () => fetch)
  vi.stubGlobal('useToast', () => toast)
  fetch.mockResolvedValue({ data: { alreadyAttended: false, attendanceMethod: 'SIGNATURE' } })
})
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks() })

function open(props = {}) {
  const page = mount(PtSignature, { props: { session, ...props }, global: { stubs: {
    AppModal: { props: ['dismissible'], template: '<div :data-dismissible="dismissible"><slot name="header" /><slot /></div>' },
  } } })
  const pad = page.get<HTMLElement>('.pad')
  pad.element.setPointerCapture = vi.fn()
  // Shown at half size and away from the corner: the ink must not depend on either.
  pad.element.getBoundingClientRect = () => ({ left: 10, top: 20, width: 300, height: 150 }) as DOMRect
  const at = (type: string, x: number, y: number, more = {}) =>
    pad.trigger(type, { clientX: x, clientY: y, pointerId: 1, button: 0, ...more })
  const draw = async (...points: [number, number][]) => {
    await at('pointerdown', ...points[0]!)
    for (const point of points.slice(1)) await at('pointermove', ...point)
    await at('pointerup', ...points.at(-1)!)
  }
  const button = (text: string) => page.findAll<HTMLButtonElement>('button').find(b => b.text() === text)!
  return { page, at, draw, button, ink: () => page.findAll('.pad path') }
}

it('names who is signing for what before anything is drawn, and cannot be confirmed blank', async () => {
  const { page, button, draw } = open()
  for (const text of ['小安', '2030-01-01 09:00', '林教練', '主店', '簽名即確認出席本堂課，並扣 1 堂']) expect(page.text()).toContain(text)
  expect(page.get('[data-dismissible]').attributes('data-dismissible')).toBe('false') // a stroke ending outside must not close it
  expect(button('確認簽到').element.disabled).toBe(true)
  await draw([50, 50]) // a dot is not a signature
  expect(button('確認簽到').element.disabled).toBe(true)
  await draw([50, 50], [90, 60])
  expect(button('確認簽到').element.disabled).toBe(false)
  await button('清除').trigger('click')
  expect(button('確認簽到').element.disabled).toBe(true)
})

it('sends coordinates only, whatever size the pad is shown at, and nothing outside it', async () => {
  const { page, draw, button } = open()
  await draw([10, 20], [160, 95], [900, 900], [-50, -50])
  await draw([60, 45], [61.234, 46.789])
  await button('確認簽到').trigger('click')
  await flushPromises()
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/coach/pt/sessions/s1/signature', expect.objectContaining({ method: 'POST', body: {
    strokes: [[{ x: 0, y: 0 }, { x: 300, y: 150 }, { x: 600, y: 300 }, { x: 0, y: 0 }], [{ x: 100, y: 50 }, { x: 102.5, y: 53.6 }]] } }))
  expect(toast.success).toHaveBeenCalledWith('小安 已簽名，完成簽到')
  expect(page.emitted('close')).toEqual([[true]])
})

it('follows one finger or pen at a time and ignores other mouse buttons', async () => {
  const { at, ink } = open()
  await at('pointerdown', 50, 50, { button: 2 })
  await at('pointermove', 70, 70)
  expect(ink()).toHaveLength(0)
  await at('pointerdown', 50, 50)
  await at('pointerdown', 200, 100, { pointerId: 2 })
  await at('pointermove', 210, 110, { pointerId: 2 })
  await at('pointerup', 210, 110, { pointerId: 2 })
  await at('pointermove', 60, 60)
  await at('pointercancel', 60, 60)
  await at('pointermove', 90, 90)
  expect(ink().map(path => path.attributes('d'))).toEqual(['M80 60L100 80h0'])
})

it('never holds more than the server accepts', async () => {
  const { page, at, button, ink } = open()
  at('pointerdown', 50, 50)
  for (let i = 0; i < 6000; i++) at('pointermove', 60 + i % 2, 60)
  await at('pointerup', 60, 60)
  await at('pointerdown', 90, 90)
  expect(ink()).toHaveLength(1)
  await button('確認簽到').trigger('click')
  expect(fetch.mock.calls[0]![1].body.strokes.flat()).toHaveLength(5000)
  await flushPromises()
  await page.setProps({ session: { ...session, id: 's2' } })
  for (let i = 0; i < 250; i++) { at('pointerdown', 50, 50); at('pointerup', 50, 50) }
  await flushPromises()
  expect(ink()).toHaveLength(200)
})

it('sends once on repeated taps, cannot be left meanwhile, and keeps the ink when it fails', async () => {
  const { page, draw, button, ink } = open()
  let fail!: (error: unknown) => void
  fetch.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  await draw([50, 50], [90, 60])
  const confirm = button('確認簽到')
  confirm.element.click()
  confirm.element.click()
  await flushPromises()
  expect(fetch).toHaveBeenCalledTimes(1)
  for (const text of ['返回', '清除']) expect(button(text).element.disabled).toBe(true)
  await draw([20, 30], [40, 50]) // the ink on screen stays what was sent
  expect(ink()).toHaveLength(1)
  fail({ data: { error: '目前不在點名開放時間內' } })
  await flushPromises()
  expect(page.get('[role="alert"]').text()).toContain('目前不在點名開放時間內')
  expect(ink()).toHaveLength(1)
  expect(page.emitted('close')).toBeUndefined()
  await button('確認簽到').trigger('click')
  await flushPromises()
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(page.emitted('close')).toEqual([[true]])
})

it('reloads the list when left after a failure, and not when simply left', async () => {
  const { page, draw, button } = open()
  await button('返回').trigger('click')
  fetch.mockRejectedValueOnce(new Error('offline'))
  await draw([50, 50], [90, 60])
  await button('確認簽到').trigger('click')
  await flushPromises()
  expect(page.get('[role="alert"]').text()).toContain('筆跡還在')
  await button('返回').trigger('click')
  expect(page.emitted('close')).toEqual([[false], [true]])
})

it('says so when the lesson was already checked in another way, but not on a retried signature', async () => {
  const { draw, button } = open()
  await draw([50, 50], [90, 60])
  fetch.mockResolvedValueOnce({ data: { alreadyAttended: true, attendanceMethod: 'QR' } })
  await button('確認簽到').trigger('click')
  await flushPromises()
  expect(toast.warning).toHaveBeenCalledWith('學員已用其他方式簽到，這次簽名未保存')
  expect(toast.success).not.toHaveBeenCalled()
  fetch.mockResolvedValueOnce({ data: { alreadyAttended: true, attendanceMethod: 'SIGNATURE' } })
  await draw([50, 50], [90, 60])
  await button('確認簽到').trigger('click')
  await flushPromises()
  expect(toast.success).toHaveBeenCalledOnce()
})

it('starts blank for the next member and after closing', async () => {
  const { page, draw, ink } = open()
  const storage = vi.spyOn(Storage.prototype, 'setItem')
  await draw([50, 50], [90, 60])
  await page.setProps({ session: { ...session, id: 's2', memberName: '小美' } })
  expect(ink()).toHaveLength(0)
  expect(storage).not.toHaveBeenCalled()
})
