export interface AuditOperation {
  operationId: string
  at: string
  actor: { type: string | null; name: string | null; id: string | null }
  summary: string
  reverted: boolean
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
  revert: { revertible: boolean; mode: 'generic' | 'resume_contract' | 'void_payment' | null; reason: string | null }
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
