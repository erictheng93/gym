export interface QueuedRequest {
  id: string
  url: string
  method: 'POST' | 'PUT' | 'DELETE'
  body?: unknown
  headers?: Record<string, string>
  timestamp: number
  retryCount: number
  maxRetries: number
  type: string
  optimisticId?: string
  /** Account that queued it: kept through a session expiry and only ever sent as this account */
  owner?: string | null
  description?: string
}

export interface CacheEntry<T = unknown> {
  key: string
  data: T
  timestamp: number
  expiresAt: number
}

export interface SyncResult {
  success: boolean
  synced: number
  failed: number
  errors: Array<{ id: string; error: string }>
}

export interface OfflineSyncConfig {
  dbName: string
  stateKeyPrefix: string
  getFetch?: () => ReturnType<typeof import('../utils/sessionFetch').createSessionFetch>
  getAuthHeaders: () => Record<string, string>
  /** Id of the signed-in account, null when signed out */
  getOwner: () => string | null
}
