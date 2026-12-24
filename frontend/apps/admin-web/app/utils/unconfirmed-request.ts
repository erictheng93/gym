// request -> Idempotency-Key of attempts not yet confirmed. The map covers blocked storage; sessionStorage outlives a reload.
const memory = new Map<string, string>()

const storage = <T>(use: (store: Storage) => T): T | null => {
  try {
    return use(window.sessionStorage)
  } catch {
    return null
  }
}

/**
 * The Idempotency-Key for this exact request: the same one until `confirm` is called, also after a page reload.
 * The server stores only successful responses, so keeping the key after a refusal is harmless.
 */
export async function unconfirmedRequest(path: string, body: unknown) {
  // Only a hash is stored: the body holds amounts and notes
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([path, body])))
  const id = 'gn_idem_' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  const key = memory.get(id) ?? storage(store => store.getItem(id)) ?? crypto.randomUUID()
  memory.set(id, key)
  storage(store => store.setItem(id, key))
  return {
    key,
    confirm: () => {
      memory.delete(id)
      storage(store => store.removeItem(id))
    }
  }
}
