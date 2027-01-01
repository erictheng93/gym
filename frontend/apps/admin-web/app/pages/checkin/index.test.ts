import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { shallowMount, flushPromises } from '@vue/test-utils'
import CheckinPage from './index.vue'

vi.stubGlobal('definePageMeta', vi.fn())

const performCheckin = vi.fn()
vi.stubGlobal('useCheckin', () => ({
  todayCheckins: ref([]),
  todayCount: ref(0),
  isLoading: ref(false),
  fetchTodayCheckins: vi.fn(),
  performCheckin,
  lookupMembers: vi.fn(),
  lookupMemberByCode: vi.fn(),
  hasCheckedInToday: vi.fn().mockResolvedValue(false),
  verifyQrCheckin: vi.fn()
}))
vi.stubGlobal('useEmployees', () => ({ fetchAllEmployees: vi.fn().mockResolvedValue([]) }))

const performCheckIn = vi.fn()
vi.mock('~/composables/hr/useAttendance', () => ({
  useAttendance: () => ({
    todayAttendances: ref([]),
    todayCount: ref(0),
    isLoading: ref(false),
    fetchTodayAttendances: vi.fn(),
    getTodayAttendance: vi.fn().mockResolvedValue(null),
    performCheckIn,
    performCheckOut: vi.fn()
  })
}))

const member = (id: string, fullName: string) => ({
  id, fullName, memberCode: id, status: 'ACTIVE', avatar: null,
  branchId: 'b-1', branchName: '總店', contract: null, contractRefusal: null
})

const mountPage = async () => {
  const wrapper = shallowMount(CheckinPage)
  await flushPromises()
  return { wrapper, vm: wrapper.vm as any }
}

describe('checkin/index.vue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    performCheckin.mockResolvedValue({ alreadyCheckedIn: false, contract: null })
    performCheckIn.mockResolvedValue({ id: 'att-1', attendance_status: 'PRESENT', late_minutes: 0 })
  })
  afterEach(() => { vi.useRealTimers() })

  it('selecting another member dismisses the success panel and its timer', async () => {
    const { wrapper, vm } = await mountPage()
    await vm.selectMember({ ...member('A', '王甲'), contract: { id: 'ct-A', plan: { planType: 'TIME_BASED' } } })
    await vm.performMemberCheckin()
    await flushPromises()
    expect(performCheckin).toHaveBeenCalledWith({ memberId: 'A', branchId: 'b-1', contractId: 'ct-A', checkInMethod: 'MANUAL' })
    expect(wrapper.find('.res--done').text()).toContain('王甲')

    await vm.selectMember(member('B', '李乙'))
    await flushPromises()
    expect(wrapper.find('.res--done').exists()).toBe(false)

    vi.advanceTimersByTime(3000)
    await flushPromises()
    expect(vm.selectedMember?.id).toBe('B')
  })

  it('a refused entry turns the panel red until someone is selected again', async () => {
    performCheckin.mockResolvedValue({ refused: '剩餘次數不足' })
    const { wrapper, vm } = await mountPage()
    const row = { ...member('A', '王甲'), contract: { id: 'ct-A', plan: { planType: 'TIME_BASED' } } }
    await vm.selectMember(row)
    expect(wrapper.text()).toContain('可以入場')
    await vm.performMemberCheckin()
    await flushPromises()
    expect(wrapper.find('.res--no').text()).toContain('剩餘次數不足')
    expect(wrapper.text()).not.toContain('可以入場')

    await vm.selectMember(row)
    await flushPromises()
    expect(wrapper.text()).toContain('可以入場')
  })

  it('a check-in that finishes after another member was selected leaves that selection alone', async () => {
    let finish!: (value: unknown) => void
    performCheckin.mockReturnValue(new Promise(resolve => { finish = resolve }))
    const { wrapper, vm } = await mountPage()
    await vm.selectMember(member('A', '王甲'))
    const pending = vm.performMemberCheckin()
    await vm.selectMember(member('B', '李乙'))
    finish({ alreadyCheckedIn: false, contract: null })
    await pending
    vi.advanceTimersByTime(3000)

    expect(wrapper.find('.res--done').exists()).toBe(false)
    expect(vm.selectedMember?.id).toBe('B')
  })

  it('reports a same-day repeat as such when it finishes after another member was selected', async () => {
    const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() }
    vi.stubGlobal('useToast', () => toast)
    let finish!: (value: unknown) => void
    performCheckin.mockReturnValue(new Promise(resolve => { finish = resolve }))
    const { vm } = await mountPage()
    await vm.selectMember(member('A', '王甲'))
    const pending = vm.performMemberCheckin()
    await vm.selectMember(member('B', '李乙'))
    finish({ alreadyCheckedIn: true, contract: null })
    await pending

    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalledWith('王甲 今日已經入場過')
    expect(vm.alreadyCheckedIn).toBe(false)
  })

  it('selecting another employee dismisses the attendance success panel and its timer', async () => {
    const { wrapper, vm } = await mountPage()
    vm.activeTab = 'staff'
    await vm.selectEmployee({ id: 'A', fullName: '王甲' })
    await vm.performStaffCheckIn()
    await flushPromises()
    expect(wrapper.find('.res--done').text()).toContain('王甲')

    await vm.selectEmployee({ id: 'B', fullName: '李乙' })
    await flushPromises()
    expect(wrapper.find('.res--done').exists()).toBe(false)

    vi.advanceTimersByTime(3000)
    expect(vm.selectedEmployee?.id).toBe('B')
  })

  it('stops the camera when the page is left while the permission prompt is pending', async () => {
    const stop = vi.fn()
    let grant!: (value: unknown) => void
    const getUserMedia = vi.fn(() => new Promise(resolve => { grant = resolve }))
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
    const { wrapper, vm } = await mountPage()
    vm.scannerSupported = true
    Object.assign(window, { BarcodeDetector: class {} })

    const pending = vm.startScanner()
    wrapper.unmount()
    grant({ getTracks: () => [{ stop }] })
    await pending

    expect(stop).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
