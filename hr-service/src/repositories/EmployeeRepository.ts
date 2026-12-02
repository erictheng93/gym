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
    sourceUpdatedAt: Date | string
    fullName: string
    employeeCode?: string
    branchId?: string
    supervisorId?: string | null
    employmentStatus: 'ACTIVE' | 'INACTIVE' | 'TERMINATED'
    employmentType: 'FULL_TIME' | 'PART_TIME' | 'CONTRACT'
  }) {
    const result = await this.db.query<DbEmployeeRef>(
      `INSERT INTO employee_refs (
        external_id, full_name, employee_code, branch_id,
        pending_supervisor_external_id, employment_status, employment_type, source_updated_at
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8
      )
      ON CONFLICT (external_id) DO UPDATE SET
        full_name = EXCLUDED.full_name,
        employee_code = EXCLUDED.employee_code,
        branch_id = EXCLUDED.branch_id,
        supervisor_id = CASE WHEN $9 THEN NULL ELSE employee_refs.supervisor_id END,
        pending_supervisor_external_id = CASE WHEN $9 THEN EXCLUDED.pending_supervisor_external_id
          ELSE employee_refs.pending_supervisor_external_id END,
        employment_status = EXCLUDED.employment_status,
        employment_type = EXCLUDED.employment_type,
        synced_at = EXCLUDED.synced_at,
        source_updated_at = EXCLUDED.source_updated_at
      WHERE employee_refs.source_updated_at IS NULL OR employee_refs.source_updated_at < EXCLUDED.source_updated_at
      RETURNING *`,
      [
        data.externalId,
        data.fullName,
        data.employeeCode,
        data.branchId,
        data.supervisorId,
        data.employmentStatus,
        data.employmentType,
        data.sourceUpdatedAt,
        data.supervisorId !== undefined
      ]
    )
    // Either party can arrive last. A replay also completes a previously interrupted link.
    await this.db.query(
      `UPDATE employee_refs employee SET supervisor_id = supervisor.id, pending_supervisor_external_id = NULL
       FROM employee_refs supervisor
       WHERE employee.pending_supervisor_external_id = supervisor.external_id
         AND employee.id <> supervisor.id
         AND (employee.external_id = $1 OR supervisor.external_id = $1)`, [data.externalId]
    )
    const current = await this.db.query<DbEmployeeRef>('SELECT * FROM employee_refs WHERE external_id = $1', [data.externalId])
    return { ...current.rows[0]!, applied: result.rows.length > 0 }
  }

  async getSyncStatus() {
    const { rows } = await this.db.query<{ totalEmployees: string; lastSyncAt: Date | null }>(
      'SELECT COUNT(*) AS "totalEmployees", MAX(synced_at) AS "lastSyncAt" FROM employee_refs'
    )
    const { totalEmployees, lastSyncAt } = rows[0]!
    return { totalEmployees: Number(totalEmployees), lastSyncAt }
  }
}
