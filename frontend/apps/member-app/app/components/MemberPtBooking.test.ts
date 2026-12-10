import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { computed, onMounted, ref, watch } from 'vue'
import MemberPtBooking from './MemberPtBooking.vue'

afterEach(() => vi.unstubAllGlobals())

it.each([0, 1])('only shows slot selection to members with an eligible contract (%i credits)', async credits => {
  const api = vi.fn(async (url: string) => ({
    data: url.endsWith('/coaches') ? [{ id: 'coach', name: '陳教練' }]
      : url.endsWith('/slots') ? [{ date: '2027-01-01', startTime: '09:00' }] : { id: 'pt' },
  }))
  for (const [name, value] of Object.entries({ computed, onMounted, ref, watch })) vi.stubGlobal(name, value)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useSessionFetch', () => api)
  vi.stubGlobal('useMemberAuth', () => ({ getAuthHeader: () => ({}) }))
  vi.stubGlobal('useMemberContracts', () => ({
    fetchContracts: vi.fn().mockResolvedValue(true),
    contracts: ref([{ id: 'pack', status: 'ACTIVE', planType: 'COUNT_BASED', startDate: '2020-01-01',
      endDate: '2099-12-31', remainingCounts: 2, availableCounts: credits, planName: '十堂', contractNo: 'P1' }]),
  }))
  const wrapper = mount(MemberPtBooking)
  await flushPromises()
  if (credits === 0) {
    expect(wrapper.text()).toContain('需要有效的計次合約才能預約教練課')
    expect(wrapper.find('select').exists()).toBe(false)
  } else {
    await wrapper.get('select').setValue('coach')
    await flushPromises()
    await wrapper.get('input[type=date]').setValue('2027-01-01')
    await flushPromises()
    await wrapper.findAll('select')[1]!.setValue('09:00')
    await wrapper.findAll('select')[2]!.setValue('pack')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api).toHaveBeenCalledWith('/api/member/pt/sessions', expect.objectContaining({ method: 'POST',
      body: { coachId: 'coach', sessionDate: '2027-01-01', startTime: '09:00', contractId: 'pack' } }))
    expect(wrapper.emitted('booked')).toHaveLength(1)
  }
  wrapper.unmount()
})
