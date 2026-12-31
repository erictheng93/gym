import { getErrorStatus } from '../composables/useOfflineSyncCore'

interface SessionTokens {
  accessToken: { readonly value: string | null | undefined }
  refreshToken: { readonly value: string | null | undefined }
  refreshAccessToken: (throwOnNetwork?: boolean) => Promise<boolean | null>
}

function isUnauthorized(error: unknown) {
  const code = (error as { data?: { code?: string } })?.data?.code
  return getErrorStatus(error) === 401 && (!code || code === 'UNAUTHORIZED')
}

// Only used to decide whether an in-flight request may retry. Hono verifies every token.
export function sessionIdentity(token: string | null | undefined) {
  if (!token) return null
  try {
    const payload = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')
    const { type, sub, tokenVersion = 0, sid, jti } = JSON.parse(atob(payload))
    if (!sub || !type) return null
    return JSON.stringify([type, sub, tokenVersion, sid ?? jti])
  } catch {
    return null
  }
}

/** Account id inside a token. Only separates local data per account; Hono verifies every token. */
export function tokenSubject(token: string | null | undefined): string | null {
  const identity = sessionIdentity(token)
  return identity ? JSON.parse(identity)[1] : null
}

export function createSessionFetch(header: string, tokens: SessionTokens, expire: () => Promise<void>) {
  return async function sessionFetch<T>(url: string, options: NonNullable<Parameters<typeof $fetch>[1]> = {}): Promise<T> {
    const headers = new Headers(options.headers)
    const refresh = tokens.refreshToken.value
    try {
      return await $fetch<T>(url, options)
    } catch (error) {
      if (!isUnauthorized(error) || options.signal?.aborted) throw error
      const code = (error as { data?: { code?: string } })?.data?.code
      if (!headers.has(header) && code !== 'UNAUTHORIZED') throw error

      if (tokens.refreshToken.value !== refresh) {
        const previous = sessionIdentity(refresh)
        if (!previous || previous !== sessionIdentity(tokens.refreshToken.value)) throw error
      } else if (!await tokens.refreshAccessToken(true)) {
        if (tokens.refreshToken.value === refresh) await expire()
        throw error
      }

      const access = tokens.accessToken.value
      if (!access || options.signal?.aborted) throw error
      headers.set(header, access)
      try {
        return await $fetch<T>(url, { ...options, headers })
      } catch (retryError) {
        if (isUnauthorized(retryError) && access === tokens.accessToken.value) await expire()
        throw retryError
      }
    }
  }
}
