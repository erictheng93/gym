import { attendanceDay } from '@gym-nexus/hr-business-logic'
/**
 * Attendance Controller
 */

import { Request, Response, NextFunction } from 'express'
import { z } from 'zod'
import { AttendanceService } from '@gym-nexus/hr-business-logic'
import { AttendanceRepository, ShiftRepository } from '../repositories/index.js'
import { NotFoundError, ValidationError, ForbiddenError } from '../middleware/index.js'

// Validation schemas
const checkInSchema = z.object({
  employeeId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
  checkType: z.enum(['NORMAL', 'OVERTIME', 'MAKEUP', 'MANUAL']).optional(),
  notes: z.string().optional()
})

const checkOutSchema = z.object({
  notes: z.string().optional()
})

// Create service instances
const attendanceRepo = new AttendanceRepository()
const shiftRepo = new ShiftRepository()
const attendanceService = new AttendanceService(attendanceRepo, shiftRepo)

export class AttendanceController {
  /**
   * POST /attendance/check-in
   */
  static async checkIn(req: Request, res: Response, next: NextFunction) {
    try {
      const data = checkInSchema.parse(req.body)
      if (!req.user?.employeeId || data.employeeId !== req.user.employeeId ||
          (data.branchId && data.branchId !== req.user.branchId)) {
        throw new ForbiddenError('只能在所屬分店替自己打卡')
      }

      const { attendance, lateResult } = await attendanceService.processCheckIn({
        employeeId: data.employeeId,
        branchId: req.user.branchId,
        checkType: data.checkType,
        notes: data.notes
      })

      res.status(201).json({
        data: attendance,
        meta: {
          isLate: lateResult.isLate,
          lateMinutes: lateResult.lateMinutes
        }
      })
    } catch (error) {
      next(error)
    }
  }

  /**
   * POST /attendance/:id/check-out
   */
  static async checkOut(req: Request<{ id: string }>, res: Response, next: NextFunction) {
    try {
      const { id } = req.params
      const data = checkOutSchema.parse(req.body ?? {})
      const record = await attendanceRepo.findById(id)
      if (!record || !req.user?.employeeId || record.employeeId !== req.user.employeeId) {
        throw new NotFoundError('Attendance')
      }

      const { attendance, workResult } = await attendanceService.processCheckOut({
        attendanceId: id,
        notes: data.notes
      })

      res.json({
        data: attendance,
        meta: {
          workHours: workResult.workHours,
          overtimeHours: workResult.overtimeHours
        }
      })
    } catch (error) {
      next(error)
    }
  }

  /**
   * GET /attendance/today
   */
  static async getTodayAttendances(req: Request, res: Response, next: NextFunction) {
    try {
      const { branchId } = req.query

      const user = req.user!
      if (!user.isAdmin && !user.employeeId) throw new ForbiddenError('Employee ID is required')
      const attendances = await attendanceRepo.findTodayByBranch(
        branchId as string | undefined, user.isAdmin ? undefined : user.employeeId
      )

      res.json({
        data: attendances,
        meta: {
          total: attendances.length,
          date: attendanceDay()
        }
      })
    } catch (error) {
      next(error)
    }
  }

  /**
   * GET /attendance/employee/:employeeId/today
   */
  static async getEmployeeTodayAttendance(req: Request<{ id?: string; employeeId?: string }>, res: Response, next: NextFunction) {
    try {
      const targetId = (req.params.id || req.params.employeeId) || req.user?.employeeId

      if (!targetId) {
        throw new ValidationError('Employee ID is required')
      }

      if (!req.user?.isAdmin && req.user?.employeeId !== targetId) {
        throw new ForbiddenError('You can only view your own attendance records')
      }

      const attendance = await attendanceService.getTodayAttendance(targetId)

      if (!attendance) {
        throw new NotFoundError('No attendance record found for today')
      }

      res.json({ data: attendance })
    } catch (error) {
      next(error)
    }
  }

  /**
   * GET /attendance/employee/:employeeId
   */
  static async getEmployeeAttendances(req: Request<{ id?: string; employeeId?: string }>, res: Response, next: NextFunction) {
    try {
      const targetId = (req.params.id || req.params.employeeId) || req.user?.employeeId
      const { startDate, endDate } = req.query

      if (!targetId) {
        throw new ValidationError('Employee ID is required')
      }

      if (!req.user?.isAdmin && req.user?.employeeId !== targetId) {
        throw new ForbiddenError('You can only view your own attendance records')
      }

      if (!startDate || !endDate) {
        throw new ValidationError('startDate and endDate are required')
      }

      const attendances = await attendanceRepo.findByDateRange(
        targetId,
        startDate as string,
        endDate as string
      )

      res.json({
        data: attendances,
        meta: {
          total: attendances.length,
          startDate,
          endDate
        }
      })
    } catch (error) {
      next(error)
    }
  }

  /**
   * GET /attendance/:id
   */
  static async getById(req: Request<{ id: string }>, res: Response, next: NextFunction) {
    try {
      const { id } = req.params

      const attendance = await attendanceRepo.findById(id)

      if (!attendance || (!req.user?.isAdmin && attendance.employeeId !== req.user?.employeeId)) {
        throw new NotFoundError('Attendance record not found')
      }

      res.json({ data: attendance })
    } catch (error) {
      next(error)
    }
  }
}
