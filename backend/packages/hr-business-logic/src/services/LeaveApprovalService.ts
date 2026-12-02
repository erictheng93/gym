/**
 * 休假審核服務
 * 處理休假申請和審核的業務邏輯
 */

import type {
  ILeaveRequest,
  ILeaveApprovalLog,
  IApplyLeaveParams,
  IReviewLeaveParams,
  ILeaveValidationResult,
  LeaveType,
  LeaveStatus
} from '../types/index.js'
import type {
  ILeaveRequestRepository,
  ILeaveBalanceRepository,
  ILeaveApprovalLogRepository,
  IEmployeeRepository
} from '../interfaces/index.js'
import { calculateLeaveDays } from '../calculations/index.js'
import {
  validateLeaveRequest,
  validateApprovalPermission,
  canReviewLeaveRequest,
  canCancelLeaveRequest
} from '../validators/index.js'

export class LeaveConflictError extends Error {}

/**
 * 休假審核服務
 */
export class LeaveApprovalService {
  private leaveRequestRepo: ILeaveRequestRepository
  private balanceRepo: ILeaveBalanceRepository
  private approvalLogRepo: ILeaveApprovalLogRepository
  private employeeRepo: IEmployeeRepository

  constructor(
    leaveRequestRepo: ILeaveRequestRepository,
    balanceRepo: ILeaveBalanceRepository,
    approvalLogRepo: ILeaveApprovalLogRepository,
    employeeRepo: IEmployeeRepository
  ) {
    this.leaveRequestRepo = leaveRequestRepo
    this.balanceRepo = balanceRepo
    this.approvalLogRepo = approvalLogRepo
    this.employeeRepo = employeeRepo
  }

  /**
   * 提交休假申請
   */
  async applyLeave(params: IApplyLeaveParams): Promise<{
    leaveRequest: ILeaveRequest
    validation: ILeaveValidationResult
  }> {
    const existing = await this.leaveRequestRepo.findByEmployeeId(params.employeeId)
    const balanceAllocations: { year: number; days: number }[] = []
    const validation: ILeaveValidationResult = { isValid: true, errors: [], warnings: [], daysRequested: 0 }
    if (params.startDate > params.endDate || (params.isHalfDay && params.startDate !== params.endDate)) {
      throw new LeaveConflictError('請確認請假起迄日期')
    }
    if (calculateLeaveDays(params.startDate, params.endDate, params.isHalfDay) > 999.99) {
      throw new LeaveConflictError('請假天數超出可記錄範圍')
    }
    for (let start = params.startDate; start <= params.endDate;) {
      const year = Number(start.slice(0, 4))
      const lastDay = `${year}-12-31`
      const end = params.endDate < lastDay ? params.endDate : lastDay
      const balance = await this.balanceRepo.findByEmployeeAndType(params.employeeId, params.leaveType, year)
      const part = validateLeaveRequest({ ...params, startDate: start, endDate: end }, balance, existing)
      if (!part.isValid) throw new LeaveConflictError(part.errors.join(', '))
      validation.daysRequested += part.daysRequested
      validation.warnings.push(...part.warnings)
      if (balance) {
        await this.updateBalance(params.employeeId, params.leaveType, year, part.daysRequested, 0)
        balanceAllocations.push({ year, days: part.daysRequested })
      }
      if (end === params.endDate) break
      start = `${year + 1}-01-01`
    }

    // 建立休假申請
    const leaveRequest = await this.leaveRequestRepo.create({
      employeeId: params.employeeId,
      leaveType: params.leaveType,
      startDate: params.startDate,
      endDate: params.endDate,
      daysRequested: validation.daysRequested,
      balanceAllocations,
      reason: params.reason || null,
      leaveStatus: 'PENDING',
      isHalfDay: params.isHalfDay || false,
      halfDayType: params.halfDayType || null,
      submittedAt: new Date().toISOString()
    })

    // 記錄審核歷史
    await this.approvalLogRepo.create({
      leaveRequestId: leaveRequest.id,
      actionBy: params.employeeId,
      action: 'SUBMIT',
      previousStatus: null,
      newStatus: 'PENDING',
      notes: '提交休假申請'
    })

    return { leaveRequest, validation }
  }

  /**
   * 審核休假申請
   */
  async reviewLeave(params: IReviewLeaveParams): Promise<{
    leaveRequest: ILeaveRequest
    approvalLog: ILeaveApprovalLog
  }> {
    const { leaveRequestId, approverId, action, notes } = params

    // 取得休假申請
    const request = await this.leaveRequestRepo.findById(leaveRequestId)
    if (!request) {
      throw new Error('找不到休假申請')
    }

    // 驗證狀態
    const reviewValidation = canReviewLeaveRequest(request.leaveStatus, action)
    if (!reviewValidation.canReview) {
      throw new Error(reviewValidation.reason)
    }

    // 驗證審核權限
    const approverEmployee = await this.employeeRepo.findById(approverId)
    const isAdmin = approverEmployee
      ? await this.employeeRepo.isAdmin(approverEmployee.id)
      : false

    const supervisorChain = await this.getSupervisorChain(request.employeeId)

    const permissionValidation = validateApprovalPermission(
      approverId,
      request.employeeId,
      supervisorChain,
      isAdmin
    )

    if (!permissionValidation.canApprove) {
      throw new Error(permissionValidation.reason)
    }

    // 更新休假申請
    const newStatus: LeaveStatus = action === 'APPROVE' ? 'APPROVED' : 'REJECTED'

    const updatedRequest = await this.leaveRequestRepo.update(leaveRequestId, {
      leaveStatus: newStatus,
      approverId,
      approvedAt: new Date().toISOString(),
      approvalNotes: notes || null
    })

    // 記錄審核歷史
    const approvalLog = await this.approvalLogRepo.create({
      leaveRequestId,
      actionBy: approverId,
      action: action === 'APPROVE' ? 'APPROVE' : 'REJECT',
      previousStatus: 'PENDING',
      newStatus,
      notes: notes || null
    })

    await this.applyAllocations(request, -1, action === 'APPROVE' ? 1 : 0)

    return { leaveRequest: updatedRequest, approvalLog }
  }

  /**
   * 取消休假申請
   */
  async cancelLeave(
    leaveRequestId: string,
    requesterId: string
  ): Promise<ILeaveRequest> {
    // 取得休假申請
    const request = await this.leaveRequestRepo.findById(leaveRequestId)
    if (!request) {
      throw new Error('找不到休假申請')
    }

    // 驗證取消權限
    const cancelValidation = canCancelLeaveRequest(
      request.leaveStatus,
      requesterId,
      request.employeeId
    )
    if (!cancelValidation.canCancel) {
      throw new Error(cancelValidation.reason)
    }

    // 更新休假申請
    const updatedRequest = await this.leaveRequestRepo.update(leaveRequestId, {
      leaveStatus: 'CANCELLED'
    })

    // 記錄審核歷史
    await this.approvalLogRepo.create({
      leaveRequestId,
      actionBy: requesterId,
      action: 'CANCEL',
      previousStatus: request.leaveStatus,
      newStatus: 'CANCELLED',
      notes: '取消申請'
    })

    await this.applyAllocations(request, request.leaveStatus === 'PENDING' ? -1 : 0, request.leaveStatus === 'APPROVED' ? -1 : 0)
    return updatedRequest
  }

  private async applyAllocations(request: ILeaveRequest, pending: number, used: number) {
    let allocations = request.balanceAllocations
    if (!allocations) {
      // Legacy applications reserved the entire duration in the start year.
      const year = Number(request.startDate.slice(0, 4))
      const balance = await this.balanceRepo.findByEmployeeAndType(request.employeeId, request.leaveType, year)
      if (!balance && !['ANNUAL', 'COMPENSATORY'].includes(request.leaveType)) return
      allocations = [{ year, days: request.daysRequested }]
    }
    for (const { year, days } of allocations) {
      await this.updateBalance(request.employeeId, request.leaveType, year, days * pending, days * used)
    }
  }

  private async updateBalance(employeeId: string, leaveType: LeaveType, year: number, pending: number, used: number) {
    const result = await this.balanceRepo.atomicUpdate(employeeId, leaveType, year, pending, used)
    if (!result.success) throw new LeaveConflictError('休假餘額異常，無法更新')
  }

  /**
   * 獲取員工的上級鏈
   */
  private async getSupervisorChain(employeeId: string): Promise<string[]> {
    const chain: string[] = []
    let currentId: string | null = employeeId
    const visited = new Set<string>()
    const maxDepth = 10

    while (currentId && chain.length < maxDepth) {
      if (visited.has(currentId)) break
      visited.add(currentId)

      const employee = await this.employeeRepo.findById(currentId)
      if (!employee || !employee.supervisorId) break

      chain.push(employee.supervisorId)
      currentId = employee.supervisorId
    }

    return chain
  }

  /**
   * 檢查是否為員工的上級
   */
  async isSupervisorOf(approverId: string, employeeId: string): Promise<boolean> {
    const chain = await this.getSupervisorChain(employeeId)
    return chain.includes(approverId)
  }
}
