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
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/employees`
})

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
  const { pool } = await import('../config/database.js')
  await pool.end()
  vi.unstubAllEnvs()
})

function send(employees: unknown[], timestamp = Date.now()) {
  const body = JSON.stringify({ employees })
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-timestamp': String(timestamp),
      'x-webhook-signature': createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
    },
    body
  })
}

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
    const response = await send([{ ...employee, supervisorId: supervisor.id }, invalid, supervisor])
    expect(response.status).toBe(200)
    const { meta, data } = await response.json()
    expect(meta).toEqual({ total: 3, synced: 2, failed: 1 })
    expect(data.map((row: { externalId: string }) => row.externalId)).toEqual([employee.id, invalid.id, supervisor.id])
    const { rows } = await pool.query('SELECT supervisor_id FROM employee_refs WHERE id = $1', [data[0].id])
    expect(rows[0].supervisor_id).toBe(data[2].id)
  } finally {
    await pool.query('DELETE FROM employee_refs WHERE external_id IN ($1, $2, $3)', [employee.id, supervisor.id, invalid.id])
  }
})
