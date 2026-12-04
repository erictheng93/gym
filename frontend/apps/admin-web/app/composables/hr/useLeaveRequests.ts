/**
 * useLeaveRequests - 休假管理 composable
 * 包含：休假申請、審核、餘額查詢
 */

import { useFetch } from '~/composables/core/useFetch'
import type { LeaveRequest, LeaveBalance, LeaveApprovalLog } from '~/types/schema'

const inFlightLeaveBalancesMap = new Map<string, Promise<void>>()
const inFlightLeaveRequestsMap = new Map<string, Promise<void>>()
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
  const isLeavesLoading = useState('hr_leaves_loading', () => false)
  const leavesTotalCount = useState('hr_leaves_total', () => 0)

  /** After a successful write: the next read sends a fresh GET and reads already in flight are discarded */
  const invalidateLeaveReads = () => {
    leaveGeneration++
    inFlightLeaveBalancesMap.clear()
    inFlightLeaveRequestsMap.clear()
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
    const key = JSON.stringify(options || {})
    const existing = inFlightLeaveRequestsMap.get(key)
    if (existing) return existing

    const generation = leaveGeneration
    const promise = (async () => {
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

        if (generation !== leaveGeneration) return // started before a write: stale
        leaveRequests.value = result.data
        leavesTotalCount.value = result.total
      } catch (error) {
        if (generation !== leaveGeneration) return
        console.error('Failed to fetch leave requests:', error)
      } finally {
        if (generation === leaveGeneration) {
          isLeavesLoading.value = false
          inFlightLeaveRequestsMap.delete(key)
        }
      }
    })()

    inFlightLeaveRequestsMap.set(key, promise)
    return promise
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
      } catch (error) {
        if (generation !== leaveGeneration) return
        console.error('Failed to fetch pending approvals:', error)
      } finally {
        if (generation === leaveGeneration) inFlightPendingApprovalsMap.delete(supervisorId)
      }
    })()

    inFlightPendingApprovalsMap.set(supervisorId, promise)
    return promise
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
    isLeavesLoading,
    leavesTotalCount,
    // Query
    fetchLeaveBalances,
    fetchLeaveRequests,
    fetchPendingApprovals,
    fetchApprovalHistory,
    // Actions
    applyLeave,
    reviewLeave,
    cancelLeave
  }
}

export default useLeaveRequests
