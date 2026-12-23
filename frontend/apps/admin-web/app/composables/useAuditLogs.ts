export interface AuditOperation {
  operationId: string
  at: string
  actor: { type: string | null; name: string | null; id: string | null }
  counts: { type: string; action: string; count: number }[]
  /** Who or what the operation is about; null when it cannot be named. */
  subject: string | null
  reverted: boolean
  revertedBy: string | null
  revertsOperationId: string | null
  reason: string | null
  ipAddress?: string | null
}
export interface AuditChange {
  id: string
  resourceType: string
  resourceId: string | null
  action: string
  oldValues: Record<string, unknown> | null
  newValues: Record<string, unknown> | null
  redacted: string[]
}
export interface AuditDetail {
  operation: AuditOperation
  changes: AuditChange[]
  /** `effects` says what a revert would do right now; `conflicts` what stands in its way. */
  revert: { revertible: boolean; mode: 'generic' | 'flow' | null; reason: string | null; effects: string[]; conflicts: AuditConflict[] }
}
export interface AuditConflict { resourceType: string; resourceId: string | null; fields: string[] }

export function useAuditLogs() {
  const baseURL = (useRuntimeConfig().public.apiBaseUrl || 'http://localhost:8056') + '/api/audit-logs'
  const options = { baseURL, credentials: 'include' as const, retry: 0 }
  return {
    list: (query: Record<string, string>) => $fetch<{data: AuditOperation[]; nextCursor: string | null}>('', { ...options, query }),
    detail: (id: string) => $fetch<AuditDetail>('/operations/' + encodeURIComponent(id), options),
    revert: (id: string, reason: string) => $fetch<{operationId: string}>('/operations/' + encodeURIComponent(id) + '/revert',
      { ...options, method: 'POST', body: { reason } })
  }
}
