/**
 * useMakeupRequests - 補打卡管理 composable
 * 包含：補打卡申請、審核、考勤更新
 */

import { useFetch } from '~/composables/core/useFetch'
import { createLatestListRequest } from '~/utils/latest-list-request'
import { apiErrorMessage } from '~/utils/api-error'
import type { MakeupRequest, MakeupApprovalLog } from '~/types/schema'

const listRequests = createLatestListRequest<string>()
const inFlightPendingMakeupApprovalsMap = new Map<string, Promise<void>>()
// Bumped by every successful makeup-request write: a read started before it must not write its result
let makeupGeneration = 0

export const useMakeupRequests = () => {
  const { readItems, apiFetch, createItem } = useFetch()

  // ============================================
  // 狀態
  // ============================================

  const makeupRequests = useState<MakeupRequest[]>('hr_makeup_requests', () => [])
  const pendingMakeupApprovals = useState<MakeupRequest[]>('hr_pending_makeup_approvals', () => [])
  const isPendingMakeupFailed = useState('hr_pending_makeup_failed', () => false)
  const isMakeupLoading = useState('hr_makeup_loading', () => false)
  const makeupTotalCount = useState('hr_makeup_total', () => 0)

  /** After a successful write: the next read sends a fresh GET and reads already in flight are discarded */
  const invalidateMakeupReads = () => {
    makeupGeneration++
    listRequests.clear()
    inFlightPendingMakeupApprovalsMap.clear()
    isMakeupLoading.value = false
  }

  // ============================================
  // 補打卡申請查詢
  // ============================================

  /**
   * 取得員工補打卡申請
   */
  const fetchMakeupRequests = async (
    options?: {
      employeeId?: string
      status?: string
      page?: number
      limit?: number
    },
    force = false
  ) => {
    return listRequests.run(JSON.stringify(options || {}), force, async (isCurrent) => {
      isMakeupLoading.value = true
      const { employeeId, status, page = 1, limit = 20 } = options || {}

      try {
        const filter: Record<string, unknown> = {}
        if (employeeId) filter.employee_id = employeeId
        if (status) filter.request_status = status

        const result = await readItems<MakeupRequest>('makeup_requests', {
          filter,
          sort: 'date_created',
          sortOrder: 'desc',
          limit,
          page
        })

        if (!isCurrent()) return // superseded by a newer read or a write
        makeupRequests.value = result.data
        makeupTotalCount.value = result.total
      } catch (error) {
        if (!isCurrent()) return
        console.error('Failed to fetch makeup requests:', error)
      } finally {
        if (isCurrent()) isMakeupLoading.value = false
      }
    })
  }

  /**
   * 取得待審核的補打卡申請（主管用）
   */
  const fetchPendingMakeupApprovals = async (supervisorId: string, force = false) => {
    if (!force && inFlightPendingMakeupApprovalsMap.has(supervisorId)) {
      return inFlightPendingMakeupApprovalsMap.get(supervisorId)
    }

    const generation = makeupGeneration
    const promise = (async () => {
      try {
        const result = await readItems<MakeupRequest>('makeup_requests', {
          filter: { request_status: 'PENDING', reviewable: true },
          limit: 1000
        })
        if (generation !== makeupGeneration) return // started before a write: stale
        pendingMakeupApprovals.value = result.data
        isPendingMakeupFailed.value = false
      } catch (error) {
        if (generation !== makeupGeneration) return
        console.error('Failed to fetch pending makeup approvals:', error)
        isPendingMakeupFailed.value = true
        useToast().error(apiErrorMessage(error, '載入待審核申請失敗'))
      } finally {
        if (generation === makeupGeneration) inFlightPendingMakeupApprovalsMap.delete(supervisorId)
      }
    })()

    inFlightPendingMakeupApprovalsMap.set(supervisorId, promise)
    return promise
  }

  // ============================================
  // 補打卡申請操作
  // ============================================

  /**
   * 申請補打卡
   */
  const applyMakeup = async (makeupData: {
    employeeId: string
    branchId: string
    targetDate: string
    makeupType: 'CHECK_IN' | 'CHECK_OUT' | 'BOTH'
    requestedCheckIn?: string
    requestedCheckOut?: string
    reason: string
  }) => {
    const data = await createItem<MakeupRequest>('makeup_requests', {
      employee_id: makeupData.employeeId,
      branch_id: makeupData.branchId,
      target_date: makeupData.targetDate,
      makeup_type: makeupData.makeupType,
      requested_check_in: makeupData.requestedCheckIn || null,
      requested_check_out: makeupData.requestedCheckOut || null,
      reason: makeupData.reason,
      request_status: 'PENDING',
      submitted_at: new Date().toISOString()
    })

    if (!data) {
      throw new Error('Failed to create makeup request')
    }

    invalidateMakeupReads()
    return data
  }

  /**
   * 審核補打卡
   */
  const reviewMakeup = async (
    makeupRequestId: string,
    _approverId: string,
    action: 'APPROVE' | 'REJECT',
    notes?: string
  ) => {
    const response = await apiFetch<MakeupRequest>(`/makeup_requests/${makeupRequestId}`, {
      method: 'PATCH', body: { action, notes }
    })
    invalidateMakeupReads()
    return response.data
  }

  /**
   * 取消補打卡申請
   */
  const cancelMakeup = async (makeupRequestId: string, _employeeId: string) => {
    const response = await apiFetch<MakeupRequest>(`/makeup_requests/${makeupRequestId}`, {
      method: 'PATCH', body: { action: 'CANCEL' }
    })
    invalidateMakeupReads()
    return response.data
  }

  /**
   * 取得補打卡審核歷程
   */
  const fetchMakeupApprovalHistory = async (makeupRequestId: string) => {
    const result = await readItems<MakeupApprovalLog>('makeup_approval_logs', {
      filter: { makeup_request_id: makeupRequestId },
      sort: 'date_created'
    })
    return result.data
  }

  return {
    // State
    makeupRequests,
    pendingMakeupApprovals,
    isPendingMakeupFailed,
    isMakeupLoading,
    makeupTotalCount,
    // Query
    fetchMakeupRequests,
    fetchPendingMakeupApprovals,
    fetchMakeupApprovalHistory,
    // Actions
    applyMakeup,
    reviewMakeup,
    cancelMakeup
  }
}

export default useMakeupRequests
