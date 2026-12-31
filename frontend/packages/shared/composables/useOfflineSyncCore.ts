/**
 * Shared offline sync core factory
 * Provides IndexedDB caching and request queuing with fresh auth tokens and strict FIFO sync
 */
import type { QueuedRequest, CacheEntry, SyncResult, OfflineSyncConfig } from '../types/offline-sync'

interface SyncFailure { id: string; operation: string; message: string }
const FAILURE_PREFIX = 'sync-failure:'
const failureRange = () => IDBKeyRange.bound(FAILURE_PREFIX, FAILURE_PREFIX + '\uffff')
const operationLabels: Record<string, string> = {
  attendance: '點名', cancel_class: '取消課程', workout: '運動紀錄', booking: '預約', review: '課程評價',
}

const DB_VERSION = 1
// Retryable failures are dropped only past maxRetries AND this age, so an outage or deploy cannot discard work
const MIN_GIVE_UP_AGE_MS = 24 * 60 * 60 * 1000
// As long as the refresh cookie: after that, whoever left the queue behind is not coming back to it
const FOREIGN_QUEUE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const STORES = {
  cache: 'cache',
  queue: 'pending_requests',
} as const

// Per-dbName scoping for module-level state
const dbInstances = new Map<string, Promise<IDBDatabase>>()
const listenersInitializedSet = new Set<string>()
const activeSyncs = new Map<string, { promise: Promise<SyncResult>; controller: AbortController }>()
// Strictly increasing queue timestamps per dbName, so FIFO order survives same-millisecond enqueues
const lastTimestamps = new Map<string, number>()

const nextTimestamp = (dbName: string): number => {
  const ts = Math.max(Date.now(), (lastTimestamps.get(dbName) ?? 0) + 1)
  lastTimestamps.set(dbName, ts)
  return ts
}

const getPath = (url: string): string => {
  try {
    return new URL(url, 'http://local').pathname
  } catch {
    return url.split('?')[0] ?? url
  }
}

export const getErrorStatus = (error: unknown): number | undefined => {
  const e = error as { statusCode?: number; status?: number; response?: { status?: number } } | null
  return e?.statusCode ?? e?.status ?? e?.response?.status
}

// Network failures (no status), timeouts, rate limits and 5xx are transient; other 4xx are not
export const isRetryableError = (error: unknown): boolean => {
  const status = getErrorStatus(error)
  return status === undefined || status === 408 || status === 429 || status >= 500
}

const referencesTempId = (request: QueuedRequest, id: string) =>
  request.url.includes(id) || (JSON.stringify(request.body)?.includes(id) ?? false)

// Returns a copy with tempId replaced by serverId in url/body, or null if not referenced
const replaceTempId = (
  request: QueuedRequest,
  tempId: string,
  serverId: string
): QueuedRequest | null => {
  const bodyJson = request.body === undefined ? undefined : JSON.stringify(request.body)
  if (!request.url.includes(tempId) && !bodyJson?.includes(tempId)) return null
  const replace = (value: string) => value.split(`pending-${tempId}`).join(serverId).split(tempId).join(serverId)
  return {
    ...request,
    url: replace(request.url),
    body: bodyJson === undefined ? undefined : JSON.parse(replace(bodyJson)),
  }
}

// A cached optimistic item can be edited after its create has already left the queue.
const hasUnresolvedTempId = (request: QueuedRequest) => {
  const localId = /^(?:pending-)?\d{13}-[a-z0-9]{1,9}$/
  return getPath(request.url).split('/').some(segment => localId.test(segment))
}

const extractServerId = (response: unknown): string | undefined => {
  const data = (response as { data?: { id?: unknown } } | null)?.data
  const id = data?.id
  return typeof id === 'string' || typeof id === 'number' ? String(id) : undefined
}

const initDB = (dbName: string): Promise<IDBDatabase> => {
  const existing = dbInstances.get(dbName)
  if (existing) return existing
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB not available'))

  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName, DB_VERSION)

    request.onerror = () => reject(request.error)

    request.onsuccess = () => {
      const db = request.result
      db.onclose = () => { dbInstances.delete(dbName) }
      db.onversionchange = () => {
        db.close()
        dbInstances.delete(dbName)
      }
      resolve(db)
    }

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result

      if (!db.objectStoreNames.contains(STORES.cache)) {
        db.createObjectStore(STORES.cache, { keyPath: 'key' })
      }

      if (!db.objectStoreNames.contains(STORES.queue)) {
        const queueStore = db.createObjectStore(STORES.queue, { keyPath: 'id' })
        queueStore.createIndex('timestamp', 'timestamp', { unique: false })
        queueStore.createIndex('type', 'type', { unique: false })
      }
    }
  })
  dbInstances.set(dbName, opening)
  opening.catch(() => dbInstances.delete(dbName))
  return opening
}

const generateId = (): string => {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`
}

/**
 * Factory that creates an offline sync composable scoped to a specific app/db
 */
export const createOfflineSync = (config: OfflineSyncConfig) => {
  const { dbName, stateKeyPrefix, getAuthHeaders, getOwner } = config
  /** Whether a queued request belongs to the account signed in now. Read the owner once: it comes from cookies. */
  const ownFilter = () => {
    const owner = getOwner()
    return (request: QueuedRequest) => (request.owner ?? null) === owner
  }

  return () => {
    const sessionFetch: ReturnType<NonNullable<OfflineSyncConfig['getFetch']>> = config.getFetch?.() ?? ((url, options) => $fetch(url, options))
    const isOnline = useState<boolean>(`${stateKeyPrefix}online`, () =>
      typeof navigator !== 'undefined' ? navigator.onLine : true
    )
    const pendingCount = useState<number>(`${stateKeyPrefix}pending_count`, () => 0)
    const isSyncing = useState<boolean>(`${stateKeyPrefix}syncing`, () => false)
    const failures = useState<SyncFailure[]>(`${stateKeyPrefix}failures`, () => [])
    const lastSyncAt = useState<number | null>(`${stateKeyPrefix}last`, () => null)

    // ---- Listeners ----

    const setupListeners = () => {
      if (typeof window === 'undefined' || listenersInitializedSet.has(dbName)) return
      listenersInitializedSet.add(dbName)

      const updateOnlineStatus = () => {
        isOnline.value = navigator.onLine
      }

      window.addEventListener('online', () => {
        updateOnlineStatus()
        syncPendingRequests().catch(() => {})
      })
      window.addEventListener('offline', updateOnlineStatus)
      // Network reachability can recover without an online event (e.g. after a cold start).
      window.setInterval(() => {
        if (navigator.onLine && pendingCount.value && document.visibilityState === 'visible') {
          updateOnlineStatus()
          syncPendingRequests().catch(() => {})
        }
      }, 15_000)

      updateOnlineStatus()
      loadPendingCount()
      loadFailures().catch(() => {})
      pruneExpiredCache().catch(() => {})
    }

    const loadPendingCount = async () => {
      const isOwn = ownFilter()
      try {
        const db = await initDB(dbName)
        const tx = db.transaction(STORES.queue, 'readwrite')
        const store = tx.objectStore(STORES.queue)
        const read = store.getAll()

        read.onsuccess = () => {
          const rows = read.result as QueuedRequest[]
          for (const row of rows) {
            if (!isOwn(row) && Date.now() - row.timestamp > FOREIGN_QUEUE_TTL_MS) store.delete(row.id)
          }
          pendingCount.value = rows.filter(isOwn).length
          if (isOnline.value && pendingCount.value > 0) syncPendingRequests().catch(() => {})
        }
      } catch {
        // IndexedDB not available
      }
    }

    const loadFailures = async () => {
      const db = await initDB(dbName)
      const store = db.transaction(STORES.cache, 'readonly').objectStore(STORES.cache)
      const entries = await new Promise<CacheEntry<SyncFailure>[]>((resolve, reject) => {
        const read = store.getAll(failureRange())
        read.onsuccess = () => resolve(read.result)
        read.onerror = () => reject(read.error)
      })
      failures.value = entries.filter(entry => entry.expiresAt >= Date.now()).map(entry => entry.data)
    }

    const dismissFailures = async () => {
      const db = await initDB(dbName)
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORES.cache, 'readwrite')
        tx.objectStore(STORES.cache).delete(failureRange())
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
      failures.value = []
    }

    // The failure notice and removal from the replay queue commit together.
    const recordFailure = async (request: QueuedRequest, message: string) => {
      const db = await initDB(dbName)
      const rejected = new Map<string, SyncFailure>()
      const now = Date.now()
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORES.cache, STORES.queue], 'readwrite')
        const queue = tx.objectStore(STORES.queue)
        const rejectItem = (item: QueuedRequest, reason: string) => {
          const failure = { id: item.id, operation: item.description || operationLabels[item.type] || '離線操作', message: reason }
          rejected.set(item.id, failure)
          queue.delete(item.id)
          tx.objectStore(STORES.cache).put({
            key: FAILURE_PREFIX + item.id, data: failure, timestamp: now, expiresAt: now + 30 * 86400000,
          })
        }
        rejectItem(request, message)
        if (request.method === 'POST') {
          const read = queue.index('timestamp').getAll()
          read.onsuccess = () => {
            // Parents are enqueued before their temporary ids can be referenced.
            for (const item of read.result as QueuedRequest[]) {
              if ([...rejected.keys()].some(id => referencesTempId(item, id))) {
                rejectItem(item, '前置操作失敗，請重新建立後再操作')
              }
            }
          }
        }
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
      pendingCount.value = Math.max(0, pendingCount.value - rejected.size)
      failures.value = [...(failures.value ?? []), ...rejected.values()]
      return rejected
    }

    // ---- Queue Operations ----

    const queueRequest = async (
      request: Omit<QueuedRequest, 'id' | 'timestamp' | 'retryCount'>,
      uniqueForOptimisticId = false
    ): Promise<string> => {
      const owner = getOwner()
      const db = await initDB(dbName)
      const queuedRequest: QueuedRequest = {
        ...request,
        id: generateId(),
        owner,
        timestamp: nextTimestamp(dbName),
        retryCount: 0,
      }

      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORES.queue, 'readwrite')
        const store = tx.objectStore(STORES.queue)
        let existing: QueuedRequest | undefined
        if (uniqueForOptimisticId && request.optimisticId) {
          const read = store.index('type').getAll(request.type)
          read.onsuccess = () => {
            existing = (read.result as QueuedRequest[]).find(item => item.optimisticId === request.optimisticId && item.owner === owner)
            if (!existing) store.add(queuedRequest)
          }
        } else {
          store.add(queuedRequest)
        }
        tx.oncomplete = () => {
          if (!existing) pendingCount.value++
          resolve(existing?.id ?? queuedRequest.id)
        }
        tx.onabort = () => reject(tx.error)
      })
    }

    const removeFromQueue = async (id: string): Promise<void> => {
      const db = await initDB(dbName)
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORES.queue, 'readwrite')
        const store = tx.objectStore(STORES.queue)
        const deleteRequest = store.delete(id)

        deleteRequest.onsuccess = () => {
          pendingCount.value = Math.max(0, pendingCount.value - 1)
          resolve()
        }
        deleteRequest.onerror = () => reject(deleteRequest.error)
      })
    }

    const getPendingRequests = async (): Promise<QueuedRequest[]> => {
      const isOwn = ownFilter()
      const db = await initDB(dbName)
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORES.queue, 'readonly')
        const store = tx.objectStore(STORES.queue)
        const index = store.index('timestamp')
        const request = index.getAll()

        request.onsuccess = () => resolve((request.result as QueuedRequest[]).filter(isOwn))
        request.onerror = () => reject(request.error)
      })
    }

    /** The session ended by itself: stop sending, but keep the queue for when the same account signs in again. */
    const suspendSync = () => {
      activeSyncs.get(dbName)?.controller.abort()
      activeSyncs.delete(dbName)
      isSyncing.value = false
    }

    /** Deletes this account's queued requests; another account's stay until it signs in again. */
    const clearQueue = async (): Promise<void> => {
      const isOwn = ownFilter()
      activeSyncs.get(dbName)?.controller.abort()
      try {
        const db = await initDB(dbName)
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORES.queue, 'readwrite')
          const store = tx.objectStore(STORES.queue)
          activeSyncs.delete(dbName)
          isSyncing.value = false
          const read = store.getAll()
          read.onsuccess = () => {
            for (const row of read.result as QueuedRequest[]) if (isOwn(row)) store.delete(row.id)
          }

          tx.oncomplete = () => {
            pendingCount.value = 0
            resolve()
          }
          tx.onabort = () => reject(tx.error)
        })
      } catch {
        // Ignore errors
      }
    }

    // ---- Sync ----

    const executeRequest = async (
      request: QueuedRequest, signal: AbortSignal
    ): Promise<{ ok: true; data: unknown } | { ok: false; retryable: boolean; status?: number; message: string }> => {
      try {
        // Get fresh auth headers at sync time (fixes stale token issue)
        const freshHeaders = getAuthHeaders()
        const data = await sessionFetch(request.url, {
          method: request.method,
          headers: { ...freshHeaders, 'Idempotency-Key': request.headers?.['Idempotency-Key'] ?? request.id },
          signal,
          body: request.body as Record<string, unknown> | undefined,
        })
        return { ok: true, data }
      } catch (error) {
        const data = (error as { data?: { error?: unknown; message?: unknown } })?.data
        const detail = data?.error ?? data?.message
        return { ok: false, retryable: isRetryableError(error), status: getErrorStatus(error),
          message: typeof detail === 'string' ? detail.slice(0, 240) : '伺服器拒絕請求，請檢查後重新操作' }
      }
    }

    const updateRetryCount = async (request: QueuedRequest): Promise<void> => {
      const db = await initDB(dbName)
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORES.queue, 'readwrite')
        const store = tx.objectStore(STORES.queue)
        const updatedRequest = { ...request, retryCount: request.retryCount + 1 }
        const putRequest = store.put(updatedRequest)

        putRequest.onsuccess = () => resolve()
        putRequest.onerror = () => reject(putRequest.error)
      })
    }

    // Remove a synced request and persist its dependents (temp id -> server id) in one
    // transaction, so a crash can neither re-send the create nor strand a temp id.
    const commitSynced = async (id: string, serverId?: string): Promise<QueuedRequest[]> => {
      const db = await initDB(dbName)
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORES.queue, 'readwrite')
        const store = tx.objectStore(STORES.queue)
        store.delete(id)
        const dependents: QueuedRequest[] = []
        if (serverId) {
          // Include mutations enqueued while the server was handling this request.
          const read = store.getAll()
          read.onsuccess = () => {
            for (const queued of read.result as QueuedRequest[]) {
              const rewritten = replaceTempId(queued, id, serverId)
              if (rewritten) {
                store.put(rewritten)
                dependents.push(rewritten)
              }
            }
          }
        }
        tx.oncomplete = () => {
          pendingCount.value = Math.max(0, pendingCount.value - 1)
          resolve(dependents)
        }
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    }

    const syncPendingRequests = async (): Promise<SyncResult> => {
      if (!isOnline.value) {
        return { success: false, synced: 0, failed: 0, errors: [] }
      }

      // Deduplicate concurrent sync calls via a Promise-based lock
      const existing = activeSyncs.get(dbName)
      if (existing) return existing.promise
      const controller = new AbortController()
      const { signal } = controller

      const doSync = async (): Promise<SyncResult> => {
        isSyncing.value = true
        const result: SyncResult = { success: true, synced: 0, failed: 0, errors: [] }

        const replay = async () => {
          const pending = await getPendingRequests()
          signal.throwIfAborted()
          pendingCount.value = pending.length

          const blockedPaths = new Set<string>() // paths with a retryable failure this run
          const blockedTempIds = new Set<string>() // queue ids of failed creates

          const terminalIds = new Set<string>()
          const rejectChain = async (request: QueuedRequest, reason: string) => {
            for (const [id, failure] of await recordFailure(request, reason)) {
              terminalIds.add(id)
              result.failed++
              result.errors.push({ id, error: failure.message })
            }
          }

          // The timestamp index already returns requests oldest first.
          const batch = new Map(pending.map(request => [request.id, request] as const))
          for (const request of batch.values()) {
            signal.throwIfAborted()
            if (terminalIds.has(request.id)) continue
            if (request.retryCount >= request.maxRetries && Date.now() - request.timestamp > MIN_GIVE_UP_AGE_MS) {
              await rejectChain(request, '超過 24 小時仍無法同步，請重新操作')
              continue
            }
            const path = getPath(request.url)
            const isBlocked = blockedPaths.has(path)
              || [...blockedTempIds].some(id => referencesTempId(request, id))

            // A transient failure earlier in this run: hold back later mutations on the
            // same resource (left untouched in the queue, retried on the next sync)
            if (isBlocked) {
              blockedPaths.add(path)
              blockedTempIds.add(request.id)
              result.failed++
              result.errors.push({ id: request.id, error: '前置請求失敗，已暫緩同步' })
              continue
            }

            if (hasUnresolvedTempId(request)) {
              await rejectChain(request, '找不到前置操作建立的資料，請重新操作')
              continue
            }

            try {
              const outcome = await executeRequest(request, signal)
              signal.throwIfAborted()
              if (outcome.ok) {
                // Later requests may reference this request's queue id as an offline temp id
                const serverId = extractServerId(outcome.data)
                const dependents = await commitSynced(request.id, serverId)
                for (const dependent of dependents) {
                  if (batch.has(dependent.id)) batch.set(dependent.id, dependent)
                }
                result.synced++
              } else {
                if (outcome.retryable) {
                  if (outcome.status !== undefined) await updateRetryCount(request)
                  blockedPaths.add(path)
                  blockedTempIds.add(request.id)
                  result.failed++
                  result.errors.push({ id: request.id, error: '同步失敗，將稍後重試' })
                } else {
                  await rejectChain(request, outcome.message)
                }
              }
            } catch {
              blockedPaths.add(path)
              blockedTempIds.add(request.id)
              result.failed++
              result.errors.push({ id: request.id, error: '同步過程發生錯誤' })
            }
          }

          signal.throwIfAborted()
          // Pages refetch on this: a run that settled nothing (retry every 15 s) must stay silent
          if (result.synced || terminalIds.size) lastSyncAt.value = Date.now()
          result.success = result.failed === 0
        }

        try {
          if (typeof navigator !== 'undefined' && navigator.locks) {
            await navigator.locks.request(`${dbName}:sync`, { signal }, replay)
          } else {
            await replay()
          }
        } catch (error) {
          result.success = false
          result.errors.push({
            id: 'sync',
            error: error instanceof Error ? error.message : '同步過程發生錯誤',
          })
        } finally {
          if (!signal.aborted) {
            isSyncing.value = false
            activeSyncs.delete(dbName)
          }
        }

        return result
      }

      const promise = doSync()
      activeSyncs.set(dbName, { promise, controller })
      return promise
    }

    // ---- Cache Operations ----

    const getCache = async <T>(key: string): Promise<T | null> => {
      try {
        const db = await initDB(dbName)
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(STORES.cache, 'readonly')
          const store = tx.objectStore(STORES.cache)
          const request = store.get(key)

          request.onsuccess = () => {
            const entry = request.result as CacheEntry<T> | undefined
            resolve(entry && entry.expiresAt >= Date.now() ? entry.data : null)
          }
          request.onerror = () => reject(request.error)
        })
      } catch {
        return null
      }
    }

    const setCache = async <T>(
      key: string,
      data: T,
      ttlMs: number = 5 * 60 * 1000
    ): Promise<void> => {
      try {
        const db = await initDB(dbName)
        const entry: CacheEntry<T> = {
          key,
          data,
          timestamp: Date.now(),
          expiresAt: Date.now() + ttlMs,
        }

        return await new Promise((resolve, reject) => {
          const tx = db.transaction(STORES.cache, 'readwrite')
          const store = tx.objectStore(STORES.cache)
          const request = store.put(entry)

          request.onsuccess = () => resolve()
          request.onerror = () => reject(request.error)
        })
      } catch {
        // Ignore cache errors
      }
    }

    const deleteCache = async (key: string): Promise<void> => {
      try {
        const db = await initDB(dbName)
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(STORES.cache, 'readwrite')
          const store = tx.objectStore(STORES.cache)
          const request = store.delete(key)

          request.onsuccess = () => resolve()
          request.onerror = () => reject(request.error)
        })
      } catch {
        // Ignore cache errors
      }
    }

    const clearCache = async (): Promise<void> => {
      try {
        const db = await initDB(dbName)
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(STORES.cache, 'readwrite')
          const store = tx.objectStore(STORES.cache)
          const request = store.clear()

          request.onsuccess = () => resolve()
          request.onerror = () => reject(request.error)
        })
      } catch {
        // Ignore cache errors
      }
    }

    /**
     * Delete expired entries in one transaction, including keys no longer read.
     * Resolves with the number deleted once the transaction has committed.
     */
    const pruneExpiredCache = async (): Promise<number> => {
      try {
        const db = await initDB(dbName)
        const now = Date.now()
        return await new Promise((resolve) => {
          const tx = db.transaction(STORES.cache, 'readwrite')
          let pruned = 0
          // ponytail: full cursor scan; add an expiresAt index if the cache grows past a few thousand entries
          const request = tx.objectStore(STORES.cache).openCursor()
          request.onsuccess = () => {
            const cursor = request.result
            if (!cursor) return
            if ((cursor.value as CacheEntry<unknown>).expiresAt < now) {
              cursor.delete()
              pruned++
            }
            cursor.continue()
          }
          tx.oncomplete = () => resolve(pruned)
          tx.onerror = () => resolve(0)
          tx.onabort = () => resolve(0)
        })
      } catch {
        return 0
      }
    }

    /**
     * Call before the session is dropped. Queued requests pick up auth headers
     * at sync time, so anything left behind would replay under the NEXT
     * account on this device; the cache would show it this user's data.
     * Flush what the current token can still send, then wipe both stores.
     */
    const resetForLogout = async (): Promise<void> => {
      if (isOnline.value && pendingCount.value > 0) {
        // ponytail: 5s cap so a hung request cannot block logout; unsent items are dropped
        await Promise.race([
          syncPendingRequests().catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 5000)),
        ])
      }
      await Promise.all([clearCache(), clearQueue()])
      failures.value = []
    }

    /** Text for the logout confirmation when unsent items would be lost; null when nothing is pending. */
    const pendingLogoutWarning = (): string | null => {
      const n = pendingCount.value
      if (n <= 0) return null
      return isOnline.value
        ? `還有 ${n} 筆資料尚未上傳。登出時會先嘗試上傳，若上傳失敗，這些資料將被刪除且無法復原。確定要登出嗎？`
        : `目前沒有網路，還有 ${n} 筆資料尚未上傳。登出後這些資料將被刪除且無法復原。確定要登出嗎？`
    }

    // ---- Computed ----

    const hasPendingRequests = computed(() => pendingCount.value > 0)

    const syncStatusLabel = computed(() => {
      if (isSyncing.value) return '同步中...'
      if (!isOnline.value) return '離線模式'
      if (failures.value?.length) return `${failures.value.length} 項操作同步失敗`
      if (hasPendingRequests.value) return `${pendingCount.value} 項待同步`
      return '已同步'
    })

    return {
      isOnline,
      isSyncing,
      pendingCount,
      lastSyncAt,
      hasPendingRequests,
      syncStatusLabel,
      failures,
      dismissFailures,
      setupListeners,
      queueRequest,
      removeFromQueue,
      getPendingRequests,
      syncPendingRequests,
      clearQueue,
      suspendSync,
      loadPendingCount,
      getCache,
      setCache,
      deleteCache,
      clearCache,
      pruneExpiredCache,
      resetForLogout,
      pendingLogoutWarning,
    }
  }
}
