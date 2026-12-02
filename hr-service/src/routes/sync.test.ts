import { createHmac, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const secret = 'webhook-test-key'
let server: ReturnType<ReturnType<typeof express>['listen']>
let url: string

beforeAll(async () => {
  vi.stubEnv('SYNC_WEBHOOK_SECRET', secret)
  if (process.env.HR_TEST_DATABASE_URL) {
    vi.stubEnv('DATABASE_URL', process.env.HR_TEST_DATABASE_URL)
    // Force the reversed batch's subordinate to be written before its supervisor.
    vi.stubEnv('DATABASE_POOL_MAX', '1')
  }
  const { default: router } = await import('./sync.js')
  const { errorHandler } = await import('../middleware/errorHandler.js')
  server = express().use(express.json(), router, errorHandler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
  const { pool } = await import('../config/database.js')
  await pool.end()
  vi.unstubAllEnvs()
})

function send(employees: unknown[], timestamp = Date.now(), single = false) {
  const body = JSON.stringify(single ? employees[0] : { employees })
  return fetch(url + (single ? '/employee' : '/employees'), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-timestamp': String(timestamp),
      'x-webhook-signature': createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
    },
    body
  })
}

it.each([true, false])('rejects self-supervision on signed sync (single=%s)', async single => {
  const id = randomUUID()
  const employee = { id, supervisorId: id.toUpperCase(), fullName: 'Employee', employmentStatus: 'ACTIVE', employmentType: 'FULL_TIME' }
  expect((await send([employee], Date.now(), single)).status).toBe(400)
})

it('accepts a signed current batch and rejects an expired one', async () => {
  expect((await send([])).status).toBe(200)
  expect((await send([], Date.now() - 6 * 60_000)).status).toBe(401)
})

it.skipIf(!process.env.HR_TEST_DATABASE_URL)('resolves new supervisors later in a batch and preserves partial success', async () => {
  const { pool } = await import('../config/database.js')
  const employee = { id: randomUUID(), fullName: 'Employee', employmentStatus: 'ACTIVE', employmentType: 'FULL_TIME' }
  const supervisor = { ...employee, id: randomUUID(), fullName: 'Manager' }
  const invalid = { ...employee, id: randomUUID(), fullName: 'x'.repeat(256) }
  try {
    expect((await send(Array(101).fill(employee))).status).toBe(400)
    const response = await send([{ ...employee, supervisorId: supervisor.id }, invalid, supervisor])
    expect(response.status).toBe(207)
    const { meta, data, success } = await response.json()
    expect(success).toBe(false)
    expect(data[1].error).toBe('Employee sync failed')
    expect(meta).toEqual({ total: 3, synced: 2, failed: 1 })
    expect(data.map((row: { externalId: string }) => row.externalId)).toEqual([employee.id, invalid.id, supervisor.id])
    const { rows } = await pool.query('SELECT supervisor_id FROM employee_refs WHERE id = $1', [data[0].id])
    expect(rows[0].supervisor_id).toBe(data[2].id)
  } finally {
    await pool.query('DELETE FROM employee_refs WHERE external_id IN ($1, $2, $3)', [employee.id, supervisor.id, invalid.id])
  }
})


it.skipIf(!process.env.HR_TEST_DATABASE_URL)('keeps the newest source version across single and batch deliveries', async () => {
  const { pool } = await import('../config/database.js')
  const employee = { id: randomUUID(), fullName: 'Manager', employmentStatus: 'ACTIVE', employmentType: 'FULL_TIME' }
  try {
    const first = await send([{ ...employee, sourceUpdatedAt: '2026-06-01T00:00:00.000002Z' }], Date.now(), true)
    expect((await first.json()).data.applied).toBe(true)
    const stale = await send([{ ...employee, fullName: 'Old name', sourceUpdatedAt: '2026-06-01T00:00:00.000001Z' }])
    expect((await stale.json()).data[0].applied).toBe(false)
    const newer = await send([{ ...employee, fullName: 'New name', sourceUpdatedAt: '2026-06-01T00:00:00.000003Z' }])
    expect((await newer.json()).data[0].applied).toBe(true)
    expect((await pool.query('SELECT full_name FROM employee_refs WHERE external_id=$1', [employee.id])).rows[0].full_name).toBe('New name')
  } finally {
    await pool.query('DELETE FROM employee_refs WHERE external_id=$1', [employee.id])
  }
})


it.skipIf(!process.env.HR_TEST_DATABASE_URL)('revokes the former supervisor immediately and routes pending leave to the replacement after sync', async () => {
  const { pool } = await import('../config/database.js')
  const { LeaveRequestRepository } = await import('../repositories/LeaveRepository.js')
  const requests = new LeaveRequestRepository()
  const employee = { id: randomUUID(), fullName: 'Employee', employmentStatus: 'ACTIVE', employmentType: 'FULL_TIME' }
  const first = { ...employee, id: randomUUID(), fullName: 'Current manager' }
  const next = { ...employee, id: randomUUID(), fullName: 'Incoming manager' }
  const later = { ...employee, id: randomUUID(), fullName: 'Cancelled manager' }
  const state = async () => (await pool.query(
    'SELECT supervisor_id, pending_supervisor_external_id FROM employee_refs WHERE external_id = $1', [employee.id]
  )).rows[0]
  let revision = 0
  const sync = async (record: object, single = true) => {
    const version = new Date(Date.UTC(2026, 5, 1) + ++revision).toISOString()
    const response = await send([{ ...record, sourceUpdatedAt: version }], Date.now(), single)
    expect(response.status).toBe(200)
    const { data } = await response.json()
    return single ? data.id : data[0].id
  }
  try {
    const firstId = await sync(first)
    const employeeId = await sync({ ...employee, supervisorId: first.id })
    await pool.query(`INSERT INTO leave_requests(employee_id, leave_type, start_date, end_date, days_requested)
      VALUES ($1, 'PERSONAL', CURRENT_DATE, CURRENT_DATE, 1)`, [employeeId])
    expect(await requests.findPendingByApprover(firstId)).toHaveLength(1)
    await sync(employee)
    expect((await state()).supervisor_id).toBe(firstId)
    await sync({ ...employee, supervisorId: next.id }, false)
    expect(await state()).toEqual({ supervisor_id: null, pending_supervisor_external_id: next.id })
    expect(await requests.findPendingByApprover(firstId)).toHaveLength(0)
    await sync(employee)
    const nextId = await sync(next)
    expect(await state()).toEqual({ supervisor_id: nextId, pending_supervisor_external_id: null })
    expect(await requests.findPendingByApprover(nextId)).toHaveLength(1)
    await sync({ ...employee, supervisorId: later.id })
    await sync({ ...employee, supervisorId: null })
    await sync(later)
    expect(await state()).toEqual({ supervisor_id: null, pending_supervisor_external_id: null })
  } finally {
    await pool.query('DELETE FROM leave_requests WHERE employee_id = (SELECT id FROM employee_refs WHERE external_id = $1)', [employee.id])
    await pool.query('DELETE FROM employee_refs WHERE external_id = ANY($1::uuid[])', [[employee.id, first.id, next.id, later.id]])
  }
})
