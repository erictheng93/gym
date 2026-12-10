/**
 * Leave Controller
 */

import { Request, Response, NextFunction } from 'express'
import { z } from 'zod'
import { withTransaction } from '../config/database.js'
import { LeaveApprovalService, LeaveConflictError } from '@gym-nexus/hr-business-logic'
import {
  LeaveRequestRepository,
  LeaveBalanceRepository,
  LeaveApprovalLogRepository,
  EmployeeRepository
} from '../repositories/index.js'
import { ConflictError, NotFoundError, ForbiddenError, ValidationError } from '../middleware/index.js'

// Validation schemas
const applyLeaveSchema = z.object({
  employeeId: z.string().uuid(),
  leaveType: z.enum([
    'ANNUAL', 'SICK', 'PERSONAL', 'MATERNITY', 'PATERNITY',
    'BEREAVEMENT', 'MARRIAGE', 'COMPENSATORY', 'UNPAID', 'OTHER'
  ]),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  reason: z.string().optional(),
  isHalfDay: z.boolean().optional(),
  halfDayType: z.enum(['MORNING', 'AFTERNOON']).optional()
})

const reviewLeaveSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT']),
  notes: z.string().optional()
})

// Create service instances
const leaveRequestRepo = new LeaveRequestRepository()
const balanceRepo = new LeaveBalanceRepository()
const approvalLogRepo = new LeaveApprovalLogRepository()
function withLeaveService<T>(action: (service: LeaveApprovalService) => Promise<T>, applicant?: string) {
  return withTransaction(async client => {
    if (applicant) {
      // Serialize overlapping applications across leave types, including those without balances.
      await client.query('SELECT id FROM employee_refs WHERE id = $1 FOR NO KEY UPDATE', [applicant])
    }
    return action(new LeaveApprovalService(
      new LeaveRequestRepository(client),
      new LeaveBalanceRepository(client),
      new LeaveApprovalLogRepository(client),
      new EmployeeRepository(client)
    ))
  })
}

export class LeaveController {
  /**
   * POST /leave/apply
   */
  static async applyLeave(req: Request, res: Response, next: NextFunction) {
    try {
      const data = applyLeaveSchema.parse(req.body)
      if (!req.user || (!req.user.isAdmin && req.user.employeeId !== data.employeeId)) {
        throw new ForbiddenError('You can only apply for your own leave')
      }

      const { leaveRequest, validation } = await withLeaveService(service => service.applyLeave(data), data.employeeId)

      res.status(201).json({
        data: leaveRequest,
        meta: {
          daysRequested: validation.daysRequested,
          warnings: validation.warnings
        }
      })
    } catch (error) {
      next(error instanceof LeaveConflictError ? new ConflictError(error.message) : error)
    }
  }

  /**
   * POST /leave/:id/review
   */
  static async reviewLeave(req: Request<{ id: string }>, res: Response, next: NextFunction) {
    try {
      const { id } = req.params
      const data = reviewLeaveSchema.parse(req.body)

      const approverId = req.user?.employeeId
      if (!approverId) {
        throw new ForbiddenError('Approver ID is required')
      }

      const { leaveRequest, approvalLog } = await withLeaveService(service => service.reviewLeave({
        leaveRequestId: id,
        approverId,
        ...data
      }))

      res.json({
        data: leaveRequest,
        meta: {
          approvalLog
        }
      })
    } catch (error) {
      next(error instanceof LeaveConflictError ? new ConflictError(error.message) : error)
    }
  }

  /**
   * POST /leave/:id/cancel
   */
  static async cancelLeave(req: Request<{ id: string }>, res: Response, next: NextFunction) {
    try {
      const { id } = req.params

      const employeeId = req.user?.employeeId
      if (!employeeId) {
        throw new ForbiddenError('Employee ID is required')
      }

      const leaveRequest = await withLeaveService(service => service.cancelLeave(id, employeeId))

      res.json({ data: leaveRequest })
    } catch (error) {
      next(error instanceof LeaveConflictError ? new ConflictError(error.message) : error)
    }
  }

  /**
   * GET /leave/requests
   */
  static async getLeaveRequests(req: Request, res: Response, next: NextFunction) {
    try {
      const targetId = (req.query.id || req.query.employeeId || req.user?.employeeId) as string | undefined
      const { status } = req.query

      if (!targetId) {
        throw new ValidationError('employeeId is required')
      }

      if (!req.user?.isAdmin && req.user?.employeeId !== targetId) {
        throw new ForbiddenError('You can only view your own leave requests')
      }

      const requests = await leaveRequestRepo.findByEmployeeId(
        targetId,
        status as string | undefined
      )

      res.json({
        data: requests,
        meta: {
          total: requests.length
        }
      })
    } catch (error) {
      next(error)
    }
  }

  /**
   * GET /leave/requests/:id
   */
  static async getLeaveRequest(req: Request<{ id: string }>, res: Response, next: NextFunction) {
    try {
      const { id } = req.params

      const request = await leaveRequestRepo.findById(id)

      if (!request) {
        throw new NotFoundError('Leave request not found')
      }

      res.json({ data: request })
    } catch (error) {
      next(error)
    }
  }

  /**
   * GET /leave/requests/:id/history
   */
  static async getApprovalHistory(req: Request<{ id: string }>, res: Response, next: NextFunction) {
    try {
      const { id } = req.params

      const history = await approvalLogRepo.findByLeaveRequestId(id)

      res.json({
        data: history,
        meta: {
          total: history.length
        }
      })
    } catch (error) {
      next(error)
    }
  }

  /**
   * GET /leave/pending
   */
  static async getPendingApprovals(req: Request, res: Response, next: NextFunction) {
    try {
      if (!req.user?.employeeId) {
        throw new ForbiddenError('Employee ID is required')
      }

      const requests = await leaveRequestRepo.findPendingByApprover(
        req.user.employeeId
      )

      res.json({
        data: requests,
        meta: {
          total: requests.length
        }
      })
    } catch (error) {
      next(error)
    }
  }

  /**
   * GET /leave/balance/:employeeId
   */
  static async getLeaveBalance(req: Request<{ id?: string; employeeId?: string }>, res: Response, next: NextFunction) {
    try {
      const targetId = (req.params.id || req.params.employeeId || req.user?.employeeId) as string

      if (!targetId) {
        throw new ValidationError('Employee ID is required')
      }

      if (!req.user?.isAdmin && req.user?.employeeId !== targetId) {
        throw new ForbiddenError('You can only view your own leave balance')
      }

      const year = parseInt(req.query.year as string) || new Date().getFullYear()

      const balances = await balanceRepo.findAllByEmployeeAndYear(targetId, year)

      res.json({
        data: balances,
        meta: {
          year,
          total: balances.length
        }
      })
    } catch (error) {
      next(error)
    }
  }
}
