/**
 * Sync Routes - Employee synchronization from main system
 */

import { Router, type IRouter, Request, Response, NextFunction } from 'express'
import { z } from 'zod'
import crypto from 'crypto'
import { config } from '../config/index.js'
import { EmployeeRepository } from '../repositories/index.js'
import { UnauthorizedError } from '../middleware/index.js'

const router: IRouter = Router()
const employeeRepo = new EmployeeRepository()

// Validation schema for employee sync
const employeeSyncSchema = z.object({
  id: z.string().uuid(),
  fullName: z.string(),
  employeeCode: z.string().optional(),
  branchId: z.string().uuid().optional(),
  supervisorId: z.string().uuid().optional(),
  employmentStatus: z.enum(['ACTIVE', 'INACTIVE', 'TERMINATED']),
  employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'CONTRACT'])
})

const batchSyncSchema = z.object({
  employees: z.array(employeeSyncSchema)
})

/**
 * Verify webhook signature
 */
function verifyWebhookSignature(req: Request, res: Response, next: NextFunction): void {
  const signature = req.headers['x-webhook-signature'] as string
  const timestamp = req.headers['x-webhook-timestamp'] as string

  if (!config.sync.webhookSecret || typeof signature !== 'string' || typeof timestamp !== 'string') {
    throw new UnauthorizedError('Missing webhook signature')
  }

  // Check timestamp to prevent replay attacks (5 minute window)
  const timestampMs = Number(timestamp)
  const now = Date.now()
  if (!Number.isSafeInteger(timestampMs) || Math.abs(now - timestampMs) > 5 * 60 * 1000) {
    throw new UnauthorizedError('Webhook timestamp expired')
  }

  // Verify signature
  const payload = `${timestamp}.${JSON.stringify(req.body)}`
  const expectedSignature = crypto
    .createHmac('sha256', config.sync.webhookSecret)
    .update(payload)
    .digest()

  if (!/^[0-9a-f]{64}$/.test(signature) ||
      !crypto.timingSafeEqual(Buffer.from(signature, 'hex'), expectedSignature)) {
    throw new UnauthorizedError('Invalid webhook signature')
  }

  next()
}

/**
 * POST /sync/employee - Sync single employee (webhook)
 */
router.post('/employee', verifyWebhookSignature, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id, ...employeeData } = employeeSyncSchema.parse(req.body)

    const employee = await employeeRepo.upsertFromMainSystem({
      externalId: id,
      ...employeeData
    })

    res.json({
      success: true,
      data: {
        id: employee.id,
        externalId: employee.external_id,
        syncedAt: employee.synced_at
      }
    })
  } catch (error) {
    next(error)
  }
})

/**
 * POST /sync/employees - Batch sync employees
 */
router.post('/employees', verifyWebhookSignature, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { employees } = batchSyncSchema.parse(req.body)

    const batchIds = new Set(employees.map(employee => employee.id.toLowerCase()))
    const writes = await Promise.allSettled(employees.map(({ id, ...data }) =>
      employeeRepo.upsertFromMainSystem({ externalId: id, ...data })
    ))
    const results = await Promise.all(employees.map(async ({ id, supervisorId }, i) => {
      try {
        const write = writes[i]!
        if (write.status === 'rejected') throw write.reason
        const employee = write.value
        if (!employee.supervisor_id && supervisorId && batchIds.has(supervisorId.toLowerCase())) {
          await employeeRepo.resolveBatchSupervisor(employee.id, employee.sync_version, supervisorId)
        }
        return { success: true, externalId: id, id: employee.id }
      } catch (error) {
        return {
          success: false,
          externalId: id,
          error: error instanceof Error ? error.message : 'Unknown error'
        }
      }
    }))

    const successCount = results.filter(r => r.success).length

    res.json({
      success: true,
      meta: {
        total: employees.length,
        synced: successCount,
        failed: employees.length - successCount
      },
      data: results
    })
  } catch (error) {
    next(error)
  }
})

/**
 * GET /sync/status - Get sync status
 */
router.get('/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const status = await employeeRepo.getSyncStatus()

    res.json({
      success: true,
      data: {
        enabled: config.sync.enabled,
        intervalMinutes: config.sync.intervalMinutes,
        ...status
      }
    })
  } catch (error) {
    next(error)
  }
})

export default router
