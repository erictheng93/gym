/**
 * Tests for useMemberPlans composable
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const stateStore = new Map<string, { value: unknown }>()
const mockGetAuthHeader = vi.fn(() => ({ 'X-Member-Token': 'test-token' }))

vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: 'http://localhost:8056' } }))
vi.stubGlobal('useState', (key: string, init?: () => unknown) => {
  if (!stateStore.has(key)) stateStore.set(key, { value: init ? init() : undefined })
  return stateStore.get(key)!
})
vi.stubGlobal('useMemberAuth', () => ({ getAuthHeader: mockGetAuthHeader }))
const mockFetch = vi.fn()
vi.stubGlobal('useSessionFetch', () => mockFetch)

import { useMemberPlans, planTerm } from './useMemberPlans'

const plan = {
  id: 'p1', name: '月費', planType: 'TIME_BASED', description: null,
  durationMonths: 1, classCounts: null, daysPerCount: 7, includesGroupClasses: true, price: 1500,
} as const

describe('useMemberPlans', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stateStore.clear()
  })

  it('loads the catalogue with the member token', async () => {
    mockFetch.mockResolvedValueOnce({ success: true, data: [plan] })
    const { plans, isLoading, fetchPlans } = useMemberPlans()

    await fetchPlans()

    const [url, opts] = mockFetch.mock.calls[0]!
    expect(url).toBe('http://localhost:8056/api/member/plans')
    expect(opts.headers).toEqual({ 'X-Member-Token': 'test-token' })
    expect(plans.value).toEqual([plan])
    expect(isLoading.value).toBe(false)
  })

  it('posts interest and remembers the plan as sent, whether or not a new lead was created', async () => {
    mockFetch.mockResolvedValueOnce({ success: true, data: { created: false } })
    const { interested, sendInterest } = useMemberPlans()

    await sendInterest('p1')

    const [url, opts] = mockFetch.mock.calls[0]!
    expect(url).toBe('http://localhost:8056/api/member/plans/p1/interest')
    expect(opts).toMatchObject({ method: 'POST', headers: { 'X-Member-Token': 'test-token' } })
    expect(interested.value).toEqual(['p1'])
  })

  it('does not mark the plan as sent when the request fails', async () => {
    mockFetch.mockRejectedValueOnce(new Error('429'))
    const { interested, sendInterest } = useMemberPlans()

    await expect(sendInterest('p1')).rejects.toThrow('429')
    expect(interested.value).toEqual([])
  })

  it('describes the term by months or class count', () => {
    expect(planTerm(plan)).toBe('1 個月')
    const pack = { ...plan, planType: 'COUNT_BASED', durationMonths: 6, classCounts: 10 } as const
    expect(planTerm(pack)).toBe('10 堂・70 天內可退費')
    expect(planTerm({ ...pack, durationMonths: null, daysPerCount: 10 })).toBe('10 堂・100 天內可退費')
    expect(planTerm({ ...plan, durationMonths: null })).toBe('')
  })
})
