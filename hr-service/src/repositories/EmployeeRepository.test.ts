import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'

it.skipIf(!process.env.HR_TEST_DATABASE_URL)('concurrent syncs keep one employee ID', async () => {
  vi.stubEnv('DATABASE_URL', process.env.HR_TEST_DATABASE_URL!)
  const { pool } = await import('../config/database.js')
  const { EmployeeRepository } = await import('./EmployeeRepository.js')
  const repo = new EmployeeRepository()
  const employee = {
    externalId: randomUUID(),
    sourceUpdatedAt: new Date(Date.now() - 1000),
    fullName: 'Sync test',
    employmentStatus: 'ACTIVE',
    employmentType: 'FULL_TIME'
  } as const

  try {
    const writes = await Promise.allSettled(
      Array.from({ length: 12 }, () => repo.upsertFromMainSystem(employee))
    )
    const ids = writes.map(result => {
      if (result.status === 'rejected') throw result.reason
      return result.value.id
    })
    expect(new Set(ids).size).toBe(1)
    const updated = await repo.upsertFromMainSystem({ ...employee, sourceUpdatedAt: new Date(), fullName: 'Updated' })
    expect(updated).toMatchObject({ id: ids[0], full_name: 'Updated' })
    const stale = await repo.upsertFromMainSystem(employee)
    expect(stale).toMatchObject({ id: ids[0], full_name: 'Updated', applied: false })
    const summary = await repo.getSyncStatus()
    expect(summary.totalEmployees).toBeGreaterThanOrEqual(1)
    expect(summary.lastSyncAt!.getTime()).toBeGreaterThanOrEqual(updated.synced_at.getTime())
  } finally {
    await pool.query('DELETE FROM employee_refs WHERE external_id = $1', [employee.externalId])
    await pool.end()
    vi.unstubAllEnvs()
  }
})
