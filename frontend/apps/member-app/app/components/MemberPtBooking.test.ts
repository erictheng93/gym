import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { computed, onMounted, ref, watch } from 'vue'
import MemberPtBooking from './MemberPtBooking.vue'

afterEach(() => vi.unstubAllGlobals())

it.each([[0, true], [1, true], [1, false]] as const)('offers slots for eligible contracts (%i credits, coach %s)', async (credits, hasCoach) => {
  const api = vi.fn(async (url: string) => ({
    data: url.endsWith('/coaches') ? (hasCoach ? [{ id: 'coach', name: '陳教練' }] : [])
      : url.endsWith('/slots') ? [{ date: '2027-01-01', startTime: '09:00', branchId: 'other', branchName: '乙店', slotRevision: 'v1' }] : { id: 'pt' },
  }))
  for (const [name, value] of Object.entries({ computed, onMounted, ref, watch })) vi.stubGlobal(name, value)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useSessionFetch', () => api)
  vi.stubGlobal('useMemberAuth', () => ({ getAuthHeader: () => ({}) }))
  vi.stubGlobal('useMemberContracts', () => ({
    fetchContracts: vi.fn().mockResolvedValue(true),
    contracts: ref([{ id: 'pack', status: 'ACTIVE', planType: 'COUNT_BASED', startDate: '2020-01-01',
      endDate: '2020-03-10', remainingCounts: 2, availableCounts: credits, planName: '十堂', contractNo: 'P1' }]),
  }))
  const wrapper = mount(MemberPtBooking)
  await flushPromises()
  if (credits === 0) {
    expect(wrapper.text()).toContain('需要有效的計次合約才能預約教練課')
    expect(wrapper.find('select').exists()).toBe(false)
  } else if (!hasCoach) {
    expect(wrapper.text()).toContain('目前沒有可預約的教練')
    expect(wrapper.text()).not.toContain('本分店')
  } else {
    await wrapper.get('select').setValue('coach')
    await flushPromises()
    await wrapper.get('input[type=date]').setValue('2027-01-01')
    await flushPromises()
    expect(wrapper.text()).toContain('09:00 · 乙店')
    await wrapper.findAll('select')[1]!.setValue('09:00')
    await wrapper.findAll('select')[2]!.setValue('pack')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api).toHaveBeenCalledWith('/api/member/pt/sessions', expect.objectContaining({ method: 'POST',
      body: { coachId: 'coach', sessionDate: '2027-01-01', startTime: '09:00', slotRevision: 'v1', contractId: 'pack' } }))
    expect(wrapper.emitted('booked')).toHaveLength(1)
  }
  wrapper.unmount()
})

it.each([[[2, 2], '一對二'], [[2, 1], '一對一']] as const)('defaults to matching available packs %j and books a pair', async (sizes, initial) => {
  const api = vi.fn(async (url: string) => ({
    data: url.endsWith('/coaches') ? [{ id: 'coach', name: '陳教練' }]
      : url.endsWith('/slots') ? [{ startTime: '09:00', branchName: '乙店', slotRevision: 'v1' }] : { id: 'pt' },
  }))
  vi.stubGlobal('useSessionFetch', () => api)
  vi.stubGlobal('useMemberAuth', () => ({ getAuthHeader: () => ({}) }))
  vi.stubGlobal('useMemberContracts', () => ({
    fetchContracts: async () => true,
    contracts: ref([...sizes, 1].map((groupSize, i) => ({
      groupSize, id: String(i), status: 'ACTIVE', planType: 'COUNT_BASED', startDate: '2020-01-01',
      endDate: '2099-12-31', availableCounts: i === sizes.length ? 0 : 2,
    }))),
  }))
  const wrapper = mount(MemberPtBooking)
  await flushPromises()
  await wrapper.get('select').setValue('coach')
  await flushPromises()
  await wrapper.findAll('select')[1]!.setValue('09:00')
  const choices = wrapper.get('[aria-label="上課人數"]')
  expect(choices.get('[aria-pressed="true"]').text()).toBe(initial)
  await choices.findAll('button')[1]!.trigger('click')
  expect(wrapper.text()).not.toContain('最早到期')
  await wrapper.get('form').trigger('submit')
  expect(api).toHaveBeenCalledWith(expect.stringMatching(/\/sessions$/), expect.objectContaining({
    body: expect.objectContaining({ groupSize: 2 }),
  }))
  wrapper.unmount()
})
