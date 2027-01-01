import { beforeEach, describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { computed, watch, onMounted } from 'vue'
import ClassDetailPage from './index.vue'

// vitest.setup.ts replaces computed/watch/onMounted with inert fakes; a page test needs Vue's real reactivity.
vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onMounted', onMounted)
vi.stubGlobal('useRoute', () => ({ params: { classId: 'c1' } }))
vi.stubGlobal('definePageMeta', vi.fn())
vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
const fetchInstructors = vi.fn().mockResolvedValue([])
vi.mock('~/composables/useStoreManager', () => ({ useStoreManager: () => ({ isStoreManager: ref(true) }) }))

const slot = { id: 'sl1', status: 'active', dayOfWeek: 1, startTime: '07:00:00', endTime: '08:00:00', room: null,
  instructorId: null, maxCapacity: null, validFrom: null, validUntil: null }
const detail = { id: 'c1', name: '晨間瑜珈', branchId: 'b1', category: 'YOGA', difficultyLevel: 'BEGINNER', durationMinutes: 60,
  maxCapacity: 20, schedules: [slot] }
const saveSchedule = vi.fn()
const fetchSessions = vi.fn().mockResolvedValue([])
// The page writes onto the class it loads, so every test gets its own copy
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('useClasses', () => ({ fetchInstructors, getClass: vi.fn().mockResolvedValue(structuredClone(detail)), fetchSessions, saveSchedule, saveSessions: vi.fn() }))
})

describe('classes/[classId]/index.vue weekly schedule changes', () => {
  it('lists the kept sessions and skipped dates after a deactivation and reloads the sessions', async () => {
    saveSchedule.mockResolvedValue({ ok: true, data: {
      kept: [{ id: 's1', sessionDate: '2026-12-21', startTime: '07:00:00', bookedCount: 2, waitlistCount: 1 }],
      skipped: [{ sessionDate: '2026-12-16', startTime: '07:00:00', reason: '2026-12-16 教練已排休',
        sessionId: 's2', fromDate: '2026-12-14', fromStartTime: '07:00:00' }],
      cancelled: [{ id: 's3', sessionDate: '2026-12-28', startTime: '07:00:00' }, { id: 's4', sessionDate: '2027-01-04', startTime: '07:00:00' }]
    } })
    const wrapper = mount(ClassDetailPage, { global: { stubs: { NuxtLink: true, AppBadge: true, BookSessionPanel: true } } })
    await flushPromises()
    expect(fetchInstructors).toHaveBeenCalledWith('b1')
    const toggle = wrapper.findAll('button').find(button => button.text() === '停用')!
    await toggle.trigger('click')
    await flushPromises()
    expect(saveSchedule).toHaveBeenCalledWith({ status: 'inactive' }, 'sl1')
    expect(fetchSessions).toHaveBeenCalledTimes(2)
    const live = wrapper.find('[aria-live="polite"]')
    const notice = live.find('.changes')
    expect(notice.text()).toContain('已取消 2 堂沒有預約的場次：12/28（一）07:00、1/4（一）07:00')
    expect(notice.text()).toContain('1 堂已有預約或候補')
    expect(notice.text()).toContain('12/21（一）07:00 · 預約 2 人 · 候補 1 人')
    expect(notice.text()).toContain('12/14（一）07:00 的場次未能移到 12/16（三）07:00：教練已排休')
    await notice.find('button').trigger('click')
    expect(wrapper.find('.changes').exists()).toBe(false)
    expect(wrapper.find('[aria-live="polite"]').exists()).toBe(true)
  })

  it('locks only the pressed slot and keeps the class and sessions when the reload fails', async () => {
    const row = { id: 's1', sessionDate: '2027-01-04', startTime: '07:00:00', endTime: '08:00:00', sessionStatus: 'SCHEDULED', maxCapacity: 20 }
    const second = { ...slot, id: 'sl2', dayOfWeek: 2, status: 'active' }
    const getClass = vi.fn().mockResolvedValueOnce({ ...detail, schedules: [{ ...slot, status: 'active' }, second] }).mockResolvedValue(null)
    const sessions = vi.fn().mockResolvedValueOnce([row]).mockResolvedValue(null)
    let resolve!: (value: unknown) => void
    const save = vi.fn(() => new Promise(done => { resolve = done }))
    vi.stubGlobal('useClasses', () => ({ fetchInstructors, getClass, fetchSessions: sessions, saveSchedule: save, saveSessions: vi.fn() }))
    const wrapper = mount(ClassDetailPage, { global: { stubs: { NuxtLink: true, AppBadge: true, BookSessionPanel: true } } })
    await flushPromises()
    const toggles = () => wrapper.findAll<HTMLButtonElement>('.block button:last-child')

    await toggles()[0]!.trigger('click')
    expect(toggles()[0]!.text()).toBe('處理中…')
    expect(toggles()[1]!.element.disabled).toBe(false)

    resolve({ ok: true, data: { kept: [], skipped: [], cancelled: [] } })
    await flushPromises()
    expect(wrapper.text()).toContain('晨間瑜珈')
    expect(toggles()[0]!.text()).toBe('啟用')
    expect(wrapper.findAll('.sess .list-row')).toHaveLength(1)
  })
})
