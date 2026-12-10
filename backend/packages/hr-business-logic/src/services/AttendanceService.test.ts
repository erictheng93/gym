import { expect, it, vi } from 'vitest'
import { AttendanceService } from './AttendanceService.js'
import type { IAttendanceRecord } from '../types/index.js'

it.each([
  ['18:00', 8.5, 0.5, 0, 'PRESENT'],
  ['15:00', 5.5, 0, 175, 'EARLY_LEAVE'],
  ['17:55', 8.42, 0.42, 0, 'PRESENT'],
] as const)('checks out against the assigned shift at %s', async (time, workHours, overtimeHours, earlyLeaveMinutes, attendanceStatus) => {
  const record: IAttendanceRecord = {
    id: 'attendance', employeeId: 'employee', branchId: null, attendanceDate: '2026-02-01',
    checkIn: '2026-02-01T09:00:00+08:00', checkOut: null, checkType: 'NORMAL', attendanceStatus: 'PRESENT',
    lateMinutes: 0, earlyLeaveMinutes: 0, workHours: null, overtimeHours: null, notes: null,
  }
  const attendanceRepo = {
    findTodayByEmployeeId: vi.fn(), create: vi.fn(), findById: async () => record,
    update: async (_id: string, patch: Partial<IAttendanceRecord>) => ({ ...record, ...patch }),
  }
  const shiftRepo = {
    findDefaultByBranchId: vi.fn(),
    findCurrentByEmployeeId: vi.fn().mockResolvedValue({
      startTime: '09:00', endTime: '18:00', breakStart: '12:00', breakEnd: '12:30', earlyLeaveMinutes: 5,
    }),
  }
  const service = new AttendanceService(attendanceRepo, shiftRepo)
  const result = await service.processCheckOut({
    attendanceId: record.id, checkOutTime: new Date(`2026-02-01T${time}:00+08:00`),
  })
  expect(shiftRepo.findCurrentByEmployeeId).toHaveBeenCalledWith(record.employeeId)
  expect(result.attendance).toMatchObject({ workHours, overtimeHours, earlyLeaveMinutes, attendanceStatus })
  expect(result.workResult.attendanceStatus).toBe(attendanceStatus)
})
