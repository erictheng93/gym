/**
 * useMakeupRequests.test.ts
 * Tests for the makeup request management composable
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockFetchInstance } from '@test/setup'
import { useMakeupRequests } from './useMakeupRequests'
import type { MakeupRequest, MakeupApprovalLog } from '~/types/schema'

describe('useMakeupRequests', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2025-01-15T10:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('fetchMakeupRequests - 查詢補打卡申請', () => {
    it('應該成功取得補打卡申請列表', async () => {
      const mockRequests: Partial<MakeupRequest>[] = [
        {
          id: 'mr-1',
          employee_id: 'emp-1',
          target_date: '2025-01-10',
          makeup_type: 'CHECK_IN',
          request_status: 'PENDING'
        },
        {
          id: 'mr-2',
          employee_id: 'emp-1',
          target_date: '2025-01-12',
          makeup_type: 'CHECK_OUT',
          request_status: 'APPROVED'
        }
      ]

      mockFetchInstance.readItems.mockResolvedValueOnce({
        data: mockRequests,
        total: 2
      })

      const { fetchMakeupRequests, makeupRequests, makeupTotalCount, isMakeupLoading } = useMakeupRequests()

      await fetchMakeupRequests()

      expect(makeupRequests.value).toEqual(mockRequests)
      expect(makeupTotalCount.value).toBe(2)
      expect(isMakeupLoading.value).toBe(false)
      expect(mockFetchInstance.readItems).toHaveBeenCalledWith('makeup_requests', {
        filter: {},
        sort: 'date_created',
        sortOrder: 'desc',
        limit: 20,
        page: 1
      })
    })

    it('應該支援員工 ID 過濾', async () => {
      mockFetchInstance.readItems.mockResolvedValueOnce({
        data: [],
        total: 0
      })

      const { fetchMakeupRequests } = useMakeupRequests()

      await fetchMakeupRequests({ employeeId: 'emp-1' })

      expect(mockFetchInstance.readItems).toHaveBeenCalledWith(
        'makeup_requests',
        expect.objectContaining({
          filter: expect.objectContaining({
            employee_id: 'emp-1'
          })
        })
      )
    })

    it('應該支援狀態過濾', async () => {
      mockFetchInstance.readItems.mockResolvedValueOnce({
        data: [],
        total: 0
      })

      const { fetchMakeupRequests } = useMakeupRequests()

      await fetchMakeupRequests({ status: 'PENDING' })

      expect(mockFetchInstance.readItems).toHaveBeenCalledWith(
        'makeup_requests',
        expect.objectContaining({
          filter: expect.objectContaining({
            request_status: 'PENDING'
          })
        })
      )
    })

    it('應該支援分頁', async () => {
      mockFetchInstance.readItems.mockResolvedValueOnce({
        data: [],
        total: 0
      })

      const { fetchMakeupRequests } = useMakeupRequests()

      await fetchMakeupRequests({ page: 2, limit: 10 })

      expect(mockFetchInstance.readItems).toHaveBeenCalledWith(
        'makeup_requests',
        expect.objectContaining({
          page: 2,
          limit: 10
        })
      )
    })

    it('應該處理取得失敗的情況', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      mockFetchInstance.readItems.mockRejectedValueOnce(new Error('Fetch failed'))

      const { fetchMakeupRequests, isMakeupLoading } = useMakeupRequests()

      await fetchMakeupRequests()

      expect(consoleErrorSpy).toHaveBeenCalledWith('Failed to fetch makeup requests:', expect.any(Error))
      expect(isMakeupLoading.value).toBe(false)

      consoleErrorSpy.mockRestore()
    })
  })

  describe('fetchPendingMakeupApprovals - 取得待審核申請', () => {
    it('應該取得下屬的待審核補打卡申請', async () => {
      const pending = { id: 'mr-1', employee_id: 'emp-2', request_status: 'PENDING' }
      mockFetchInstance.readItems.mockResolvedValueOnce({ data: [pending], total: 1 })
      const { fetchPendingMakeupApprovals, pendingMakeupApprovals } = useMakeupRequests()
      await fetchPendingMakeupApprovals('supervisor-1')
      expect(mockFetchInstance.readItems).toHaveBeenCalledWith('makeup_requests', expect.objectContaining({
        filter: { request_status: 'PENDING', reviewable: true }
      }))
      expect(pendingMakeupApprovals.value).toHaveLength(1)
      expect(pendingMakeupApprovals.value[0]!.id).toBe('mr-1')
    })

    it('應該在沒有待審核申請時返回空陣列', async () => {
      mockFetchInstance.readItems.mockResolvedValueOnce({ data: [], total: 0 })

      const { fetchPendingMakeupApprovals, pendingMakeupApprovals } = useMakeupRequests()

      pendingMakeupApprovals.value = [{ id: 'handled' } as MakeupRequest]
      await fetchPendingMakeupApprovals('supervisor-1')

      expect(pendingMakeupApprovals.value).toEqual([])
      expect(mockFetchInstance.readItems).toHaveBeenCalledTimes(1)
      expect(mockFetchInstance.readItems).toHaveBeenCalledWith('makeup_requests', expect.objectContaining({
        filter: { request_status: 'PENDING', reviewable: true }
      }))
    })

    it('應該處理取得失敗的情況', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      mockFetchInstance.readItems.mockRejectedValueOnce(new Error('Fetch failed'))

      const { fetchPendingMakeupApprovals } = useMakeupRequests()

      await fetchPendingMakeupApprovals('supervisor-1')

      expect(consoleErrorSpy).toHaveBeenCalledWith('Failed to fetch pending makeup approvals:', expect.any(Error))

      consoleErrorSpy.mockRestore()
    })
  })

  describe('applyMakeup - 申請補打卡', () => {
    it('應該成功申請 CHECK_IN 類型補打卡', async () => {
      const createdRequest: Partial<MakeupRequest> = {
        id: 'mr-new',
        employee_id: 'emp-1',
        target_date: '2025-01-10',
        makeup_type: 'CHECK_IN',
        request_status: 'PENDING'
      }

      mockFetchInstance.createItem.mockResolvedValueOnce(createdRequest)

      const { applyMakeup } = useMakeupRequests()

      const result = await applyMakeup({
        employeeId: 'emp-1',
        branchId: 'branch-1',
        targetDate: '2025-01-10',
        makeupType: 'CHECK_IN',
        requestedCheckIn: '09:00:00',
        reason: '忘記打卡'
      })

      expect(result).toEqual(createdRequest)
      expect(mockFetchInstance.createItem).toHaveBeenCalledWith(
        'makeup_requests',
        expect.objectContaining({
          employee_id: 'emp-1',
          branch_id: 'branch-1',
          target_date: '2025-01-10',
          makeup_type: 'CHECK_IN',
          requested_check_in: '09:00:00',
          request_status: 'PENDING'
        })
      )
    })

    it('應該成功申請 CHECK_OUT 類型補打卡', async () => {
      const createdRequest: Partial<MakeupRequest> = {
        id: 'mr-new',
        makeup_type: 'CHECK_OUT'
      }

      mockFetchInstance.createItem.mockResolvedValueOnce(createdRequest)

      const { applyMakeup } = useMakeupRequests()

      await applyMakeup({
        employeeId: 'emp-1',
        branchId: 'branch-1',
        targetDate: '2025-01-10',
        makeupType: 'CHECK_OUT',
        requestedCheckOut: '18:00:00',
        reason: '忘記打卡'
      })

      expect(mockFetchInstance.createItem).toHaveBeenCalledWith(
        'makeup_requests',
        expect.objectContaining({
          makeup_type: 'CHECK_OUT',
          requested_check_out: '18:00:00'
        })
      )
    })

    it('應該成功申請 BOTH 類型補打卡', async () => {
      const createdRequest: Partial<MakeupRequest> = {
        id: 'mr-new',
        makeup_type: 'BOTH'
      }

      mockFetchInstance.createItem.mockResolvedValueOnce(createdRequest)

      const { applyMakeup } = useMakeupRequests()

      await applyMakeup({
        employeeId: 'emp-1',
        branchId: 'branch-1',
        targetDate: '2025-01-10',
        makeupType: 'BOTH',
        requestedCheckIn: '09:00:00',
        requestedCheckOut: '18:00:00',
        reason: '系統故障'
      })

      expect(mockFetchInstance.createItem).toHaveBeenCalledWith(
        'makeup_requests',
        expect.objectContaining({
          makeup_type: 'BOTH',
          requested_check_in: '09:00:00',
          requested_check_out: '18:00:00'
        })
      )
    })

    it('應該在建立失敗時拋出錯誤', async () => {
      mockFetchInstance.createItem.mockResolvedValueOnce(null)

      const { applyMakeup } = useMakeupRequests()

      await expect(applyMakeup({
        employeeId: 'emp-1',
        branchId: 'branch-1',
        targetDate: '2025-01-10',
        makeupType: 'CHECK_IN',
        reason: '忘記打卡'
      })).rejects.toThrow('Failed to create makeup request')
    })
  })

  it.each(['APPROVE', 'REJECT', 'CANCEL'] as const)('以認證身分送出 %s', async action => {
    mockFetchInstance.apiFetch.mockResolvedValueOnce({ data: { id: 'mr-1' } })
    const { reviewMakeup, cancelMakeup } = useMakeupRequests()
    const result = action === 'CANCEL'
      ? await cancelMakeup('mr-1', 'employee')
      : await reviewMakeup('mr-1', 'supervisor', action, '備註')
    expect(result?.id).toBe('mr-1')
    // no approver / employee id: the backend takes the actor from the session
    expect(mockFetchInstance.apiFetch).toHaveBeenCalledWith('/makeup_requests/mr-1', {
      method: 'PATCH', body: action === 'CANCEL' ? { action } : { action, notes: '備註' }
    })
  })

  it.each(['APPROVE', 'REJECT', 'CANCEL'] as const)('將 %s 的 API 衝突交給畫面處理', async action => {
    const conflict = Object.assign(new Error('申請已處理'), { status: 409 })
    mockFetchInstance.apiFetch.mockRejectedValueOnce(conflict)
    const { reviewMakeup, cancelMakeup } = useMakeupRequests()
    const request = action === 'CANCEL'
      ? cancelMakeup('mr-1', 'employee')
      : reviewMakeup('mr-1', 'reviewer', action, '已確認')
    await expect(request).rejects.toBe(conflict)
    expect(mockFetchInstance.apiFetch).toHaveBeenCalledTimes(1)
    expect(mockFetchInstance.createItem).not.toHaveBeenCalled()
  })

  describe('fetchMakeupApprovalHistory - 取得審核歷程', () => {
    it('應該成功取得審核歷程', async () => {
      const mockHistory: Partial<MakeupApprovalLog>[] = [
        {
          id: 'log-1',
          makeup_request_id: 'mr-1',
          action: 'SUBMIT',
          previous_status: null,
          new_status: 'PENDING'
        },
        {
          id: 'log-2',
          makeup_request_id: 'mr-1',
          action: 'APPROVE',
          previous_status: 'PENDING',
          new_status: 'APPROVED'
        }
      ]

      mockFetchInstance.readItems.mockResolvedValueOnce({
        data: mockHistory,
        total: 2
      })

      const { fetchMakeupApprovalHistory } = useMakeupRequests()

      const result = await fetchMakeupApprovalHistory('mr-1')

      expect(result).toEqual(mockHistory)
      expect(mockFetchInstance.readItems).toHaveBeenCalledWith(
        'makeup_approval_logs',
        expect.objectContaining({
          filter: { makeup_request_id: 'mr-1' }
        })
      )
    })

    it('應該在沒有歷程時返回空陣列', async () => {
      mockFetchInstance.readItems.mockResolvedValueOnce({
        data: [],
        total: 0
      })

      const { fetchMakeupApprovalHistory } = useMakeupRequests()

      const result = await fetchMakeupApprovalHistory('mr-1')

      expect(result).toEqual([])
    })
  })
})

describe('useMakeupRequests - 過期回應', () => {
  it('a slower, older list response does not overwrite the newer one', async () => {
    let finishOld!: (value: { data: unknown[], total: number }) => void
    mockFetchInstance.readItems
      .mockReturnValueOnce(new Promise(resolve => { finishOld = resolve }))
      .mockResolvedValueOnce({ data: [{ id: 'new' }], total: 1 })
    const { fetchMakeupRequests, makeupRequests, makeupTotalCount } = useMakeupRequests()

    const older = fetchMakeupRequests({ status: 'APPROVED' })
    await fetchMakeupRequests({ status: 'PENDING' })
    finishOld({ data: [{ id: 'old' }], total: 9 })
    await older

    expect(makeupRequests.value).toEqual([{ id: 'new' }])
    expect(makeupTotalCount.value).toBe(1)
  })
})
