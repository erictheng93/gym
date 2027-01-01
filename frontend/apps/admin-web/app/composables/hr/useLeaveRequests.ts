/**
 * useLeaveRequests - 休假管理 composable
 * 包含：休假申請、審核、餘額查詢
 */

import { useFetch } from '~/composables/core/useFetch'
import { createLatestListRequest } from '~/utils/latest-list-request'
import { apiErrorMessage } from '~/utils/api-error'
import type { AnnualLeaveQuota, LeaveRequest, LeaveBalance, LeaveApprovalLog } from '~/types/schema'

const inFlightLeaveBalancesMap = new Map<string, Promise<void>>()
const listRequests = createLatestListRequest<string>()
const inFlightPendingApprovalsMap = new Map<string, Promise<void>>()
// Bumped by every successful leave write: a read started before it must not write its result
let leaveGeneration = 0

export const useLeaveRequests = () => {
  const { readItems, apiFetch, createItem } = useFetch()

  // ============================================
  // 狀態
  // ============================================

  const leaveRequests = useState<LeaveRequest[]>('hr_leave_requests', () => [])
  const leaveBalances = useState<LeaveBalance[]>('hr_leave_balances', () => [])
  const pendingApprovals = useState<LeaveRequest[]>('hr_pending_approvals', () => [])
  const isPendingApprovalsFailed = useState('hr_pending_approvals_failed', () => false)
  const earlyReturnLeaves = useState<LeaveRequest[]>('hr_early_return_leaves', () => [])
  const isLeavesLoading = useState('hr_leaves_loading', () => false)
  const leavesTotalCount = useState('hr_leaves_total', () => 0)

  /** After a successful write: the next read sends a fresh GET and reads already in flight are discarded */
  const invalidateLeaveReads = () => {
    leaveGeneration++
    inFlightLeaveBalancesMap.clear()
    listRequests.clear()
    inFlightPendingApprovalsMap.clear()
    isLeavesLoading.value = false
  }

  // ============================================
  // 休假餘額
  // ============================================

  /**
   * 取得員工休假餘額
   */
  const fetchLeaveBalances = async (employeeId: string, year?: number) => {
    const currentYear = year || new Date().getFullYear()
    const key = `${employeeId}-${currentYear}`
    const existing = inFlightLeaveBalancesMap.get(key)
    if (existing) return existing

    const generation = leaveGeneration
    const promise = (async () => {
      try {
        const result = await readItems<LeaveBalance>('leave_balances', {
          filter: {
            employee_id: employeeId,
            year: currentYear
          }
        })
        if (generation !== leaveGeneration) return // started before a write: stale
        leaveBalances.value = result.data
      } catch (error) {
        if (generation !== leaveGeneration) return
        console.error('Failed to fetch leave balances:', error)
      } finally {
        if (generation === leaveGeneration) inFlightLeaveBalancesMap.delete(key)
      }
    })()

    inFlightLeaveBalancesMap.set(key, promise)
    return promise
  }

  // ============================================
  // 休假申請查詢
  // ============================================

  /**
   * 取得員工休假申請
   */
  const fetchLeaveRequests = async (options?: {
    employeeId?: string
    status?: string
    page?: number
    limit?: number
  }) => {
    return listRequests.run(JSON.stringify(options || {}), false, async (isCurrent) => {
      isLeavesLoading.value = true
      const { employeeId, status, page = 1, limit = 20 } = options || {}

      try {
        const filter: Record<string, unknown> = {}
        if (employeeId) filter.employee_id = employeeId
        if (status) filter.leave_status = status

        const result = await readItems<LeaveRequest>('leave_requests', {
          filter,
          sort: 'date_created',
          sortOrder: 'desc',
          limit,
          page
        })

        if (!isCurrent()) return // superseded by a newer read or a write
        leaveRequests.value = result.data
        leavesTotalCount.value = result.total
      } catch (error) {
        if (!isCurrent()) return
        console.error('Failed to fetch leave requests:', error)
      } finally {
        if (isCurrent()) isLeavesLoading.value = false
      }
    })
  }

  /**
   * 取得待審核的休假申請（主管用）
   */
  const fetchPendingApprovals = async (supervisorId: string) => {
    const existing = inFlightPendingApprovalsMap.get(supervisorId)
    if (existing) return existing

    const generation = leaveGeneration
    const promise = (async () => {
      try {
        const result = await readItems<LeaveRequest>('leave_requests', {
          filter: { leave_status: 'PENDING', reviewable: true },
          limit: 1000
        })
        if (generation !== leaveGeneration) return // started before a write: stale
        pendingApprovals.value = result.data
        isPendingApprovalsFailed.value = false
      } catch (error) {
        if (generation !== leaveGeneration) return
        console.error('Failed to fetch pending approvals:', error)
        isPendingApprovalsFailed.value = true
        useToast().error(apiErrorMessage(error, '載入待審核申請失敗'))
      } finally {
        if (generation === leaveGeneration) inFlightPendingApprovalsMap.delete(supervisorId)
      }
    })()

    inFlightPendingApprovalsMap.set(supervisorId, promise)
    return promise
  }

  /**
   * 取得可提早銷假的休假（主管用）：已開始，且結束未滿 31 天
   */
  const fetchEarlyReturnLeaves = async () => {
    const generation = leaveGeneration
    try {
      const result = await readItems<LeaveRequest>('leave_requests', {
        filter: { early_return: true, reviewable: true },
        limit: 1000
      })
      if (generation === leaveGeneration) earlyReturnLeaves.value = result.data
    } catch (error) {
      if (generation === leaveGeneration) console.error('Failed to fetch leaves to end early:', error)
    }
  }

  // ============================================
  // 休假申請操作
  // ============================================

  /**
   * 申請休假
   */
  const applyLeave = async (leaveData: {
    employeeId: string
    leaveType: LeaveRequest['leave_type']
    startDate: string
    endDate: string
    reason?: string
    daysRequested: number
    isHalfDay?: boolean
    halfDayType?: 'AM' | 'PM'
  }) => {
    const data = await createItem<LeaveRequest>('leave_requests', {
      employee_id: leaveData.employeeId,
      leave_type: leaveData.leaveType,
      start_date: leaveData.startDate,
      end_date: leaveData.endDate,
      reason: leaveData.reason || null,
      days_requested: leaveData.daysRequested,
      is_half_day: leaveData.isHalfDay || false,
      half_day_type: leaveData.halfDayType || null,
      leave_status: 'PENDING',
      submitted_at: new Date().toISOString()
    })

    if (!data) {
      throw new Error('Failed to create leave request')
    }

    invalidateLeaveReads()
    return data
  }

  /**
   * 審核休假
   */
  const reviewLeave = async (
    leaveRequestId: string,
    _approverId: string,
    action: 'APPROVE' | 'REJECT',
    notes?: string
  ) => {
    const response = await apiFetch<LeaveRequest>(`/leave_requests/${leaveRequestId}`, {
      method: 'PATCH', body: { action, notes }
    })
    invalidateLeaveReads()
    return response.data
  }

  /**
   * 取消休假申請
   */
  const cancelLeave = async (leaveRequestId: string, _employeeId: string) => {
    const response = await apiFetch<LeaveRequest>(`/leave_requests/${leaveRequestId}`, {
      method: 'PATCH', body: { action: 'CANCEL' }
    })
    invalidateLeaveReads()
    return response.data
  }

  /**
   * 提早銷假：休假到恢復上班日的前一天為止，只退還沒休的天數
   */
  const endLeaveEarly = async (leaveRequestId: string, returnDate: string, notes?: string) => {
    const response = await apiFetch<LeaveRequest>(`/leave_requests/${leaveRequestId}/early-return`, {
      method: 'POST', body: { return_date: returnDate, notes }
    })
    invalidateLeaveReads()
    return response.data
  }

  /** 可設定特休額度的員工（人資與主管用；沒有權限時為空） */
  const fetchAnnualQuotas = async (year: number) => {
    const result = await readItems<AnnualLeaveQuota>('leave_balances/annual', { filter: { year } })
    return result.data
  }

  const saveAnnualQuota = async (employeeId: string, year: number, totalDays: number, carriedOverDays: number) => {
    const response = await apiFetch<Partial<AnnualLeaveQuota>>('/leave_balances/annual', {
      method: 'POST', body: { employee_id: employeeId, year, total_days: totalDays, carried_over_days: carriedOverDays }
    })
    invalidateLeaveReads()
    return response.data
  }

  /**
   * 取得休假審核歷程
   */
  const fetchApprovalHistory = async (leaveRequestId: string) => {
    const result = await readItems<LeaveApprovalLog>('leave_approval_logs', {
      filter: { leave_request_id: leaveRequestId },
      sort: 'date_created'
    })
    return result.data
  }

  return {
    // State
    leaveRequests,
    leaveBalances,
    pendingApprovals,
    isPendingApprovalsFailed,
    earlyReturnLeaves,
    isLeavesLoading,
    leavesTotalCount,
    // Query
    fetchLeaveBalances,
    fetchLeaveRequests,
    fetchPendingApprovals,
    fetchEarlyReturnLeaves,
    fetchAnnualQuotas,
    fetchApprovalHistory,
    // Actions
    applyLeave,
    reviewLeave,
    cancelLeave,
    endLeaveEarly,
    saveAnnualQuota
  }
}

export default useLeaveRequests
