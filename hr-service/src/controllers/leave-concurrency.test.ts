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

    const { LeaveBalanceRepository } = await import('../repositories/LeaveRepository.js')
    expect(await new LeaveBalanceRepository().findAllByEmployeeAndYear(employeeId, year)).toMatchObject([
      { totalDays: 1, usedDays: 0, pendingDays: 0, carryOverDays: 0 },
    ])
    await expect(pool.query('UPDATE leave_balances SET pending_days=2 WHERE employee_id=$1', [employeeId]))
      .rejects.toMatchObject({ code: '23514' })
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

    await pool.query('UPDATE leave_balances SET pending_days=0 WHERE employee_id=$1', [employeeId])
    await expect(review()).rejects.toThrow('休假餘額異常')
    await pool.query('UPDATE leave_balances SET pending_days=1 WHERE employee_id=$1', [employeeId])
    const reviews = await Promise.allSettled([review(), review()])
    expect(reviews.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    const balance = await pool.query('SELECT used_days, pending_days FROM leave_balances WHERE employee_id = $1', [employeeId])
    expect(balance.rows).toEqual([{ used_days: '1.00', pending_days: '0.00' }])
    const logs = await pool.query('SELECT action FROM leave_approval_logs WHERE leave_request_id = $1 ORDER BY action', [requests.rows[0].id])
    expect(logs.rows).toEqual([{ action: 'APPROVE' }, { action: 'SUBMIT' }])
    const noBalance = (leaveType: string) => LeaveController.applyLeave({
      body: { employeeId, leaveType, startDate: `${year}-08-01`, endDate: `${year}-08-02` },
      user: { employeeId }
    } as Request, response, reject)
    const overlapping = await Promise.allSettled([noBalance('UNPAID'), noBalance('OTHER')])
    expect(overlapping.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(overlapping.find(r => r.status === 'rejected')?.reason.message).toContain('重疊')
    const startYear = year + 2
    const applyAcrossYears = () => LeaveController.applyLeave({
      body: { employeeId, leaveType: 'ANNUAL', startDate: `${startYear}-12-31`, endDate: `${startYear+1}-01-02` },
      user: { employeeId }
    } as Request, response, reject)
    const allocations = async () => (await pool.query(
      'SELECT pending_days::int AS pending, used_days::int AS used FROM leave_balances WHERE employee_id=$1 AND year >= $2 ORDER BY year',
      [employeeId, startYear]
    )).rows.map(r => [r.pending, r.used])
    const fund = (y: number, days: number) => pool.query(
      "INSERT INTO leave_balances(employee_id,leave_type,year,total_days) VALUES ($1,'ANNUAL',$2,$3)",
      [employeeId,y,days]
    )
    await fund(startYear, 1)
    await expect(applyAcrossYears()).rejects.toThrow('餘額')
    expect(await allocations()).toEqual([[0,0]])
    await fund(startYear+1, 2)
    await applyAcrossYears()
    expect(await allocations()).toEqual([[1,0],[2,0]])
    const crossId = (await pool.query('SELECT id FROM leave_requests WHERE employee_id=$1 AND start_date=$2', [employeeId,`${startYear}-12-31`])).rows[0].id
    await LeaveController.reviewLeave({ params: { id: crossId }, user: { employeeId: supervisorId },
      body: { action: 'APPROVE' } } as unknown as Request, response, reject)
    expect(await allocations()).toEqual([[0,1],[0,2]])
    await LeaveController.cancelLeave({ params: { id: crossId }, user: { employeeId } } as unknown as Request, response, reject)
    expect(await allocations()).toEqual([[0,0],[0,0]])
  } finally {
    await pool.query('DELETE FROM leave_approval_logs WHERE action_by IN ($1, $2)', [employeeId, supervisorId])
    await pool.query('DELETE FROM leave_requests WHERE employee_id = $1', [employeeId])
    await pool.query('DELETE FROM leave_balances WHERE employee_id = $1', [employeeId])
    await pool.query('DELETE FROM employee_refs WHERE id IN ($1, $2)', [employeeId, supervisorId])
    await pool.end()
    vi.unstubAllEnvs()
  }
})
