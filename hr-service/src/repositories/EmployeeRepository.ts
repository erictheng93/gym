/**
 * Employee Repository
 */

import type pg from 'pg'
import { pool } from '../config/database.js'
import type { DbEmployeeRef } from '../types/database.js'
import type { IEmployeeRepository } from '@gym-nexus/hr-business-logic'

interface EmployeeInfo {
  id: string
  supervisorId: string | null
  jobTitleId: string | null
  branchId: string | null
}

export class EmployeeRepository implements IEmployeeRepository {
  constructor(private readonly db: pg.Pool | pg.PoolClient = pool) {}

  async findById(id: string): Promise<EmployeeInfo | null> {
    const result = await this.db.query<DbEmployeeRef>(
      'SELECT * FROM employee_refs WHERE id = $1',
      [id]
    )
    const row = result.rows[0]
    if (!row) return null

    return {
      id: row.id,
      supervisorId: row.supervisor_id,
      jobTitleId: null, // Not stored in employee_refs
      branchId: row.branch_id
    }
  }

  async findByUserId(userId: string): Promise<EmployeeInfo | null> {
    // In standalone mode, userId is the same as employeeId
    return this.findById(userId)
  }

  async findByExternalId(externalId: string): Promise<EmployeeInfo | null> {
    const result = await this.db.query<DbEmployeeRef>(
      'SELECT * FROM employee_refs WHERE external_id = $1',
      [externalId]
    )
    const row = result.rows[0]
    if (!row) return null

    return {
      id: row.id,
      supervisorId: row.supervisor_id,
      jobTitleId: null,
      branchId: row.branch_id
    }
  }

  async isAdmin(employeeId: string): Promise<boolean> {
    // In standalone HR service, admin check would be done via the main system
    // For now, return false - this can be enhanced with roles table
    return false
  }

  // Employee sync methods

  async upsertFromMainSystem(data: {
    externalId: string
    fullName: string
    employeeCode?: string
    branchId?: string
    supervisorId?: string
    employmentStatus: 'ACTIVE' | 'INACTIVE' | 'TERMINATED'
    employmentType: 'FULL_TIME' | 'PART_TIME' | 'CONTRACT'
  }) {
    const result = await this.db.query<DbEmployeeRef & { sync_version: string }>(
      `INSERT INTO employee_refs (
        external_id, full_name, employee_code, branch_id,
        supervisor_id, employment_status, employment_type
      ) VALUES (
        $1, $2, $3, $4,
        (SELECT id FROM employee_refs WHERE external_id = $5),
        $6, $7
      )
      ON CONFLICT (external_id) DO UPDATE SET
        full_name = EXCLUDED.full_name,
        employee_code = EXCLUDED.employee_code,
        branch_id = EXCLUDED.branch_id,
        supervisor_id = EXCLUDED.supervisor_id,
        employment_status = EXCLUDED.employment_status,
        employment_type = EXCLUDED.employment_type,
        synced_at = EXCLUDED.synced_at
      RETURNING *, xmin::text AS sync_version`,
      [
        data.externalId,
        data.fullName,
        data.employeeCode,
        data.branchId,
        data.supervisorId,
        data.employmentStatus,
        data.employmentType
      ]
    )
    return result.rows[0]!
  }

  async resolveBatchSupervisor(employeeId: string, version: string, supervisorExternalId: string) {
    // A later sync may already have cleared or changed this employee's supervisor.
    await this.db.query(
      `UPDATE employee_refs AS employee SET supervisor_id = supervisor.id
       FROM employee_refs AS supervisor
       WHERE employee.id = $1 AND employee.xmin::text = $2 AND supervisor.external_id = $3`,
      [employeeId, version, supervisorExternalId]
    )
  }

  async getSyncStatus() {
    const { rows } = await this.db.query<{ totalEmployees: string; lastSyncAt: Date | null }>(
      'SELECT COUNT(*) AS "totalEmployees", MAX(synced_at) AS "lastSyncAt" FROM employee_refs'
    )
    const { totalEmployees, lastSyncAt } = rows[0]!
    return { totalEmployees: Number(totalEmployees), lastSyncAt }
  }
}
