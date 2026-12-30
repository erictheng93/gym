/**
 * Tests for useMemberContracts composable
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const stateStore = new Map<string, { value: unknown }>()
const mockMemberRef = { value: { id: 'member-1' } as { id: string } | null }
const mockGetAuthHeader = vi.fn(() => ({ 'X-Member-Token': 'test-token' }))

vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: 'http://localhost:8056' } }))
vi.stubGlobal('useState', (key: string, init?: () => unknown) => {
  if (!stateStore.has(key)) stateStore.set(key, { value: init ? init() : undefined })
  return stateStore.get(key)!
})
vi.stubGlobal('useMemberAuth', () => ({ member: mockMemberRef, getAuthHeader: mockGetAuthHeader }))
const mockFetch = vi.fn()
vi.stubGlobal('$fetch', mockFetch)

import { useMemberContracts, CONTRACT_STATUS_LABELS, isBookableContract } from './useMemberContracts'

const contract = {
  id: 'c1',
  contractNo: 'C000001',
  status: 'ACTIVE',
  startDate: '2026-01-01',
  endDate: '2026-02-01',
  remainingCounts: null,
  totalAmount: 1000,
  paidAmount: 1000,
  paymentStatus: 'PAID',
  displayPaymentStatus: 'PAID',
  planName: '月費',
  planType: 'TIME_BASED',
}

describe('useMemberContracts', () => {
  it('refreshes credits after attendance even when an older read finishes last', async () => {
    const response = (remainingCounts: number) => ({
      success: true,
      data: { contracts: [{ ...contract, remainingCounts }], pagination: { totalPages: 1 } },
    })
    let finish!: (result: unknown) => void
    mockFetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce(response(1))
    const session = useMemberContracts()
    const stale = session.fetchContracts()
    const fresh = session.fetchContracts(true)
    expect(mockFetch).toHaveBeenCalledTimes(2)
    await fresh
    finish(response(2))
    await stale
    await session.fetchContracts()
    expect(session.contracts.value[0]?.remainingCounts).toBe(1)
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  beforeEach(() => {
    vi.clearAllMocks()
    stateStore.clear()
    mockMemberRef.value = { id: 'member-1' }
  })

  it('calls GET /api/member/contracts with X-Member-Token (no Bearer, no member_id filter)', async () => {
    mockFetch.mockResolvedValueOnce({
      success: true,
      data: { contracts: [contract], pagination: { total: 1, page: 1, limit: 50, totalPages: 1 } },
    })
    const c = useMemberContracts()

    await c.fetchContracts()

    const [url, opts] = mockFetch.mock.calls[0]!
    expect(url).toBe('http://localhost:8056/api/member/contracts')
    expect(opts.headers).toEqual({ 'X-Member-Token': 'test-token' })
    expect(opts.query).toEqual({ page: 1, limit: 50 })
    expect(c.contracts.value).toHaveLength(1)
    expect(c.isLoading.value).toBe(false)
  })

  it('offers a class pack only while it has unreserved credits', () => {
    const pack = {
      ...contract, status: 'ACTIVE', planType: 'COUNT_BASED', includesGroupClasses: false, remainingCounts: 1,
    } as const
    const packs = [{ ...pack, availableCounts: 0 }, { ...pack, availableCounts: 1 }]
    expect(packs.filter(c => isBookableContract(c, '2026-01-10', '2026-01-15'))).toEqual([packs[1]])
  })

  it('offers only an active, started contract that covers the class date', () => {
    const month = { ...contract, status: 'ACTIVE', planType: 'TIME_BASED', includesGroupClasses: true, availableCounts: null } as const
    const bookable = (over: Record<string, unknown>) => isBookableContract({ ...month, ...over }, '2026-01-10', '2026-01-15')
    expect(bookable({})).toBe(true)
    expect(bookable({ endDate: '2026-01-15' })).toBe(true)
    expect(bookable({ endDate: '2026-01-14' })).toBe(false)
    expect(bookable({ planType: 'COUNT_BASED', availableCounts: 1, endDate: '2026-01-01' })).toBe(true) // only its refund ends then
    expect(bookable({ startDate: '2026-01-11' })).toBe(false)
    expect(bookable({ status: 'PAUSED' })).toBe(false)
    expect(bookable({ includesGroupClasses: false })).toBe(false)
  })

  it('fetches every page, not just the first 50', async () => {
    const pageOf = (id: string, page: number) => ({
      success: true,
      data: { contracts: [{ ...contract, id }], pagination: { total: 51, page, limit: 50, totalPages: 2 } },
    })
    mockFetch.mockResolvedValueOnce(pageOf('c1', 1)).mockResolvedValueOnce(pageOf('c2', 2))
    const c = useMemberContracts()

    await c.fetchContracts()

    expect(mockFetch.mock.calls.map(call => call[1].query.page)).toEqual([1, 2])
    expect(c.contracts.value.map(x => x.id)).toEqual(['c1', 'c2'])
  })

  it('drops a response that arrives after the account changed', async () => {
    mockFetch.mockImplementationOnce(async () => {
      mockMemberRef.value = { id: 'member-2' }
      return { success: true, data: { contracts: [contract], pagination: { total: 1, page: 1, limit: 50, totalPages: 1 } } }
    })
    const c = useMemberContracts()

    expect(await c.fetchContracts()).toBe(false)
    expect(c.contracts.value).toEqual([])
  })

  it('skips the request when logged out', async () => {
    mockMemberRef.value = null
    expect(await useMemberContracts().fetchContracts()).toBe(false)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('propagates errors and clears loading', async () => {
    mockFetch.mockRejectedValueOnce(new Error('boom'))
    const c = useMemberContracts()
    await expect(c.fetchContracts()).rejects.toThrow('boom')
    expect(c.isLoading.value).toBe(false)
  })

  it('labels every backend contract status in Traditional Chinese', () => {
    for (const s of ['DRAFT', 'ACTIVE', 'PAUSED', 'EXPIRED', 'CANCELLED', 'TRANSFERRED']) {
      expect(CONTRACT_STATUS_LABELS[s]).toBeTruthy()
    }
  })
})
