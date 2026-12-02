/**
 * Leave Repository
 */

import { v4 as uuidv4 } from 'uuid'
import type pg from 'pg'
import { pool } from '../config/database.js'
import type { DbLeaveRequest, DbLeaveBalance, DbLeaveApprovalLog } from '../types/database.js'
import type {
  ILeaveRequestRepository,
  ILeaveBalanceRepository,
  ILeaveApprovalLogRepository,
  ILeaveRequest,
  ILeaveBalance,
  ILeaveApprovalLog,
  LeaveType
} from '@gym-nexus/hr-business-logic'

// Mappers
function mapRequestToEntity(db: DbLeaveRequest): ILeaveRequest {
  return {
    id: db.id,
    employeeId: db.employee_id,
    leaveType: db.leave_type as LeaveType,
    startDate: db.start_date,
    endDate: db.end_date,
    daysRequested: db.days_requested,
    reason: db.reason,
    leaveStatus: db.leave_status,
    isHalfDay: db.is_half_day,
    halfDayType: db.half_day_type,
    approverId: db.approver_id,
    approvedAt: db.approved_at?.toISOString() || null,
    approvalNotes: db.approval_notes,
    submittedAt: db.submitted_at?.toISOString() || null
  }
}

function mapBalanceToEntity(db: DbLeaveBalance): ILeaveBalance {
  return {
    id: db.id,
    employeeId: db.employee_id,
    leaveType: db.leave_type as LeaveType,
    year: db.year,
    totalDays: db.total_days,
    usedDays: db.used_days,
    pendingDays: db.pending_days,
    carryOverDays: db.carry_over_days,
    expiryDate: db.expiry_date
  }
}

function mapLogToEntity(db: DbLeaveApprovalLog): ILeaveApprovalLog {
  return {
    id: db.id,
    leaveRequestId: db.leave_request_id,
    actionBy: db.action_by,
    action: db.action,
    previousStatus: db.previous_status,
    newStatus: db.new_status,
    notes: db.notes,
    createdAt: db.created_at.toISOString()
  }
}

// Leave Request Repository
export class LeaveRequestRepository implements ILeaveRequestRepository {
  constructor(private readonly db: pg.Pool | pg.PoolClient = pool) {}

  async findById(id: string): Promise<ILeaveRequest | null> {
    const result = await this.db.query<DbLeaveRequest>(
      `SELECT * FROM leave_requests WHERE id = $1
       ${this.db === pool ? '' : 'FOR NO KEY UPDATE'}`,
      [id]
    )
    return result.rows[0] ? mapRequestToEntity(result.rows[0]) : null
  }

  async create(data: Partial<ILeaveRequest>): Promise<ILeaveRequest> {
    const id = uuidv4()
    const result = await this.db.query<DbLeaveRequest>(
      `INSERT INTO leave_requests (
        id, employee_id, leave_type, start_date, end_date,
        days_requested, reason, leave_status, is_half_day,
        half_day_type, submitted_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *`,
      [
        id,
        data.employeeId,
        data.leaveType,
        data.startDate,
        data.endDate,
        data.daysRequested,
        data.reason,
        data.leaveStatus || 'PENDING',
        data.isHalfDay || false,
        data.halfDayType,
        data.submittedAt || new Date().toISOString()
      ]
    )
    return mapRequestToEntity(result.rows[0]!)
  }

  async update(id: string, data: Partial<ILeaveRequest>): Promise<ILeaveRequest> {
    const fields: string[] = []
    const values: unknown[] = []
    let paramIndex = 1

    if (data.leaveStatus !== undefined) {
      fields.push(`leave_status = $${paramIndex++}`)
      values.push(data.leaveStatus)
    }
    if (data.approverId !== undefined) {
      fields.push(`approver_id = $${paramIndex++}`)
      values.push(data.approverId)
    }
    if (data.approvedAt !== undefined) {
      fields.push(`approved_at = $${paramIndex++}`)
      values.push(data.approvedAt)
    }
    if (data.approvalNotes !== undefined) {
      fields.push(`approval_notes = $${paramIndex++}`)
      values.push(data.approvalNotes)
    }

    values.push(id)

    const result = await this.db.query<DbLeaveRequest>(
      `UPDATE leave_requests SET ${fields.join(', ')} WHERE id = $${paramIndex} RETURNING *`,
      values
    )
    return mapRequestToEntity(result.rows[0]!)
  }

  async findByEmployeeId(employeeId: string, status?: string): Promise<ILeaveRequest[]> {
    let sql = 'SELECT * FROM leave_requests WHERE employee_id = $1'
    const params: unknown[] = [employeeId]

    if (status) {
      sql += ' AND leave_status = $2'
      params.push(status)
    }

    sql += ' ORDER BY created_at DESC'

    const result = await this.db.query<DbLeaveRequest>(sql, params)
    return result.rows.map(mapRequestToEntity)
  }

  async findPendingByApprover(approverId: string): Promise<ILeaveRequest[]> {
    const result = await this.db.query<DbLeaveRequest>(
      `SELECT lr.* FROM leave_requests lr
       INNER JOIN employee_refs e ON lr.employee_id = e.id
       WHERE e.supervisor_id = $1
       AND lr.leave_status = 'PENDING'
       ORDER BY lr.submitted_at ASC`,
      [approverId]
    )
    return result.rows.map(mapRequestToEntity)
  }
}

// Leave Balance Repository
export class LeaveBalanceRepository implements ILeaveBalanceRepository {
  constructor(private readonly db: pg.Pool | pg.PoolClient = pool) {}

  async findByEmployeeAndType(
    employeeId: string,
    leaveType: LeaveType,
    year: number
  ): Promise<ILeaveBalance | null> {
    const result = await this.db.query<DbLeaveBalance>(
      `SELECT id, employee_id, leave_type, year, expiry_date,
              total_days::float8, used_days::float8, pending_days::float8, carry_over_days::float8
       FROM leave_balances
       WHERE employee_id = $1 AND leave_type = $2 AND year = $3
       ${this.db === pool ? '' : 'FOR NO KEY UPDATE'}`,
      [employeeId, leaveType, year]
    )
    return result.rows[0] ? mapBalanceToEntity(result.rows[0]) : null
  }

  async findAllByEmployeeAndYear(
    employeeId: string,
    year: number
  ): Promise<ILeaveBalance[]> {
    const result = await this.db.query<DbLeaveBalance>(
      `SELECT * FROM leave_balances
       WHERE employee_id = $1 AND year = $2
       ORDER BY leave_type`,
      [employeeId, year]
    )
    return result.rows.map(mapBalanceToEntity)
  }

  async update(id: string, data: Partial<ILeaveBalance>): Promise<ILeaveBalance> {
    const fields: string[] = []
    const values: unknown[] = []
    let paramIndex = 1

    if (data.usedDays !== undefined) {
      fields.push(`used_days = $${paramIndex++}`)
      values.push(data.usedDays)
    }
    if (data.pendingDays !== undefined) {
      fields.push(`pending_days = $${paramIndex++}`)
      values.push(data.pendingDays)
    }
    if (data.totalDays !== undefined) {
      fields.push(`total_days = $${paramIndex++}`)
      values.push(data.totalDays)
    }

    values.push(id)

    const result = await this.db.query<DbLeaveBalance>(
      `UPDATE leave_balances SET ${fields.join(', ')} WHERE id = $${paramIndex} RETURNING *`,
      values
    )
    return mapBalanceToEntity(result.rows[0]!)
  }

  async atomicUpdate(
    employeeId: string,
    leaveType: LeaveType,
    year: number,
    pendingDelta: number,
    usedDelta: number
  ): Promise<{ success: boolean; newPending: number; newUsed: number }> {
    const { rows } = await this.db.query<{ pending_days: number; used_days: number }>(
      `UPDATE leave_balances
       SET pending_days = GREATEST(0, pending_days + $4),
           used_days = GREATEST(0, used_days + $5),
           updated_at = NOW()
       WHERE employee_id = $1 AND leave_type = $2 AND year = $3
       RETURNING pending_days::float8, used_days::float8`,
      [employeeId, leaveType, year, pendingDelta, usedDelta]
    )
    const balance = rows[0]
    return {
      success: !!balance,
      newPending: balance?.pending_days ?? 0,
      newUsed: balance?.used_days ?? 0
    }
  }
}

// Leave Approval Log Repository
export class LeaveApprovalLogRepository implements ILeaveApprovalLogRepository {
  constructor(private readonly db: pg.Pool | pg.PoolClient = pool) {}

  async create(data: Partial<ILeaveApprovalLog>): Promise<ILeaveApprovalLog> {
    const id = uuidv4()
    const result = await this.db.query<DbLeaveApprovalLog>(
      `INSERT INTO leave_approval_logs (
        id, leave_request_id, action_by, action,
        previous_status, new_status, notes
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *`,
      [
        id,
        data.leaveRequestId,
        data.actionBy,
        data.action,
        data.previousStatus,
        data.newStatus,
        data.notes
      ]
    )
    return mapLogToEntity(result.rows[0]!)
  }

  async findByLeaveRequestId(leaveRequestId: string): Promise<ILeaveApprovalLog[]> {
    const result = await this.db.query<DbLeaveApprovalLog>(
      `SELECT * FROM leave_approval_logs
       WHERE leave_request_id = $1
       ORDER BY created_at ASC`,
      [leaveRequestId]
    )
    return result.rows.map(mapLogToEntity)
  }
}
