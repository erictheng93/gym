import { randomUUID } from 'node:crypto'
import type { Request, Response } from 'express'
import { expect, it, vi } from 'vitest'

it.skipIf(!process.env.HR_TEST_DATABASE_URL)('concurrent leave submissions and reviews each reserve the last day once', async () => {
  vi.stubEnv('DATABASE_URL', process.env.HR_TEST_DATABASE_URL!)
  const { pool } = await import('../config/database.js')
  const { LeaveController } = await import('./LeaveController.js')
  const employeeId = randomUUID()
  const supervisorId = randomUUID()
  const year = new Date().getFullYear() + 1
  const day = `${year}-07-01`
  const response = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response
  const reject = (error: Error) => { throw error }

  try {
    await pool.query(
      `INSERT INTO employee_refs(id, external_id, full_name, supervisor_id)
       VALUES ($1, $1, 'Supervisor', NULL), ($2, $2, 'Employee', $1)`,
      [supervisorId, employeeId]
    )
    await pool.query(
      `INSERT INTO leave_balances(employee_id, leave_type, year, total_days)
       VALUES ($1, 'ANNUAL', $2, 1)`, [employeeId, year]
    )

    const submit = () => LeaveController.applyLeave({
      body: { employeeId, leaveType: 'ANNUAL', startDate: day, endDate: day },
      user: { employeeId }
    } as Request, response, reject)
    const submissions = await Promise.allSettled([submit(), submit()])
    expect(submissions.filter(r => r.status === 'fulfilled')).toHaveLength(1)

    const requests = await pool.query('SELECT id FROM leave_requests WHERE employee_id = $1', [employeeId])
    expect(requests.rows).toHaveLength(1)
    const review = () => LeaveController.reviewLeave({
      params: { id: requests.rows[0].id }, user: { employeeId: supervisorId }, body: { action: 'APPROVE' }
    } as unknown as Request, response, reject)
    const { LeaveApprovalLogRepository } = await import('../repositories/LeaveRepository.js')
    const historyWrite = vi.spyOn(LeaveApprovalLogRepository.prototype, 'create')
    historyWrite.mockRejectedValueOnce(new Error('History unavailable'))
    await expect(review()).rejects.toThrow('History unavailable')
    historyWrite.mockRestore()

    const reviews = await Promise.allSettled([review(), review()])
    expect(reviews.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    const balance = await pool.query('SELECT used_days, pending_days FROM leave_balances WHERE employee_id = $1', [employeeId])
    expect(balance.rows).toEqual([{ used_days: '1.00', pending_days: '0.00' }])
    const logs = await pool.query('SELECT action FROM leave_approval_logs WHERE leave_request_id = $1 ORDER BY action', [requests.rows[0].id])
    expect(logs.rows).toEqual([{ action: 'APPROVE' }, { action: 'SUBMIT' }])
  } finally {
    await pool.query('DELETE FROM leave_approval_logs WHERE action_by IN ($1, $2)', [employeeId, supervisorId])
    await pool.query('DELETE FROM leave_requests WHERE employee_id = $1', [employeeId])
    await pool.query('DELETE FROM leave_balances WHERE employee_id = $1', [employeeId])
    await pool.query('DELETE FROM employee_refs WHERE id IN ($1, $2)', [employeeId, supervisorId])
    await pool.end()
    vi.unstubAllEnvs()
  }
})
