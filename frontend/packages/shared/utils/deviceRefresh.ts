import { nextTick } from 'vue'
import { getErrorStatus } from '../composables/useOfflineSyncCore'
import { sessionIdentity } from './sessionFetch'

export class SessionChanged extends Error {
  readonly status = 409
}

type Pair = { access: string; refresh: string }
type App = 'member' | 'coach'
const waitForRotationMs = 15_000

function readCookie(name: string) {
  const entry = document.cookie.split('; ').find(cookie => cookie.startsWith(name + '='))
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : null
}

// Only the digest and start time are persisted. One slot per app is enough because
// the refresh cookie is shared by all tabs. Commit the claim before calling the API.
async function openClaims(spent: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(spent))
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('gym-device-refresh', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('claims')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => resolve(open.result)
  })
  return { db, digest }
}

function updateClaim(db: IDBDatabase, app: App, spent: string, digest: string, action: 'acquire' | 'release') {
  return new Promise<{ owner: boolean; started: number }>((resolve, reject) => {
    const tx = db.transaction('claims', 'readwrite')
    const store = tx.objectStore('claims')
    const get = store.get(app)
    let owner = false
    let started = Date.now()
    get.onsuccess = () => {
      if (get.result?.digest === digest) {
        started = get.result.started
        if (action === 'release') store.delete(app)
      } else if (action === 'acquire' && readCookie(app + '_refresh_token') === spent) {
        owner = true
        store.put({ digest, started }, app)
      }
    }
    tx.oncomplete = () => resolve({ owner, started })
    tx.onabort = () => reject(tx.error ?? new Error('無法協調登入狀態'))
  })
}

export async function refreshDevice(
  app: App, spent: string, refresh: (token: string) => Promise<Pair | null>,
  setTokens: (access: string, refresh: string) => void,
): Promise<Pair | null> {
  if (typeof document === 'undefined') return refresh(spent)

  // Nuxt's cookie refs may still describe the session from before the other tab's write.
  const replacement = (): Pair | null | undefined => {
    const current = readCookie(app + '_refresh_token')
    if (current === spent) return undefined
    if (!current || !sessionIdentity(spent) || sessionIdentity(current) !== sessionIdentity(spent)) throw new SessionChanged('登入狀態已變更')
    const access = readCookie(app + '_access_token')
    return access ? { access, refresh: current } : null
  }
  const rotate = async (releaseClaim?: () => Promise<unknown>) => {
    const existing = replacement()
    if (existing !== undefined) return existing
    let pair: Pair | null
    try {
      pair = await refresh(spent)
    } catch (error) {
      if (releaseClaim && getErrorStatus(error) !== 401) await releaseClaim()
      const current = replacement()
      if (current !== undefined) return current
      throw error
    }
    if (readCookie(app + '_refresh_token') !== spent) throw new SessionChanged('登入狀態已變更')
    if (pair) {
      setTokens(pair.access, pair.refresh)
      await nextTick()
    }
    return pair
  }
  if (navigator.locks) return navigator.locks.request(app + ':refresh-token', () => rotate())
  const existing = replacement()
  if (existing !== undefined) return existing
  if (navigator.onLine === false) throw new TypeError('請連線後重試')

  let claims: Awaited<ReturnType<typeof openClaims>>
  try {
    claims = await openClaims(spent)
  } catch {
    return replacement() ?? null
  }
  const { db, digest } = claims
  try {
    const deadline = performance.now() + waitForRotationMs
    for (;;) {
      const result = replacement()
      if (result !== undefined) return result
      let claim
      try {
        claim = await updateClaim(db, app, spent, digest, 'acquire')
      } catch {
        return replacement() ?? null
      }
      if (claim.owner) return await rotate(() => updateClaim(db, app, spent, digest, 'release'))
      // A vanished tab may already have spent this credential. Only an explicit
      // release permits a retry with the same token.
      if (Date.now() - claim.started >= waitForRotationMs || performance.now() >= deadline) return replacement() ?? null
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  } finally {
    db.close()
  }
}
