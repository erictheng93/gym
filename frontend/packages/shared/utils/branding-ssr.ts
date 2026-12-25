/**
 * Shared Nitro SSR Branding Helper
 *
 * - Per-tenant+app cache with pre-rendered <style> and <script> tags
 * - In-flight promise deduplication (prevents cold-start thundering herd)
 * - Short negative-cache TTL + stale-while-error fallback (prevents 5s SSR stalls during outages)
 * - Escapes `<` in JSON script payload to prevent </script> XSS
 */

import { generateAppCriticalCSS, getFullBrandName, DEFAULT_BRANDING } from './branding-css'
import type { AppType, TenantBranding } from './branding-css'

interface CachedHeadTags {
  branding: TenantBranding
  styleTag: string
  brandingScript: string
  launchName: string
  expiresAt: number
}

const SUCCESS_TTL_MS = 5 * 60 * 1000 // 5 minutes
const FAILURE_TTL_MS = 30 * 1000 // 30 seconds negative cache

const cache = new Map<string, CachedHeadTags>()
const inFlight = new Map<string, Promise<CachedHeadTags>>()

function buildHeadTags(branding: TenantBranding, appType: AppType, ttlMs: number): CachedHeadTags {
  const criticalCSS = generateAppCriticalCSS(branding, appType)
  const safeJson = JSON.stringify(branding).replace(/</g, '\\u003c')
  return {
    branding,
    styleTag: `<style>${criticalCSS}</style>`,
    brandingScript: `<script>window.__BRANDING__=${safeJson};</script>`,
    launchName: getFullBrandName(branding, appType).replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`),
    expiresAt: Date.now() + ttlMs,
  }
}

export async function getBrandingHeadTags(
  apiBaseUrl: string,
  slug: string | undefined,
  appType: AppType
): Promise<{ styleTag: string; brandingScript: string; launchName: string }> {
  const cacheKey = `${appType}:${apiBaseUrl}:${slug || ''}`
  const now = Date.now()
  const existing = cache.get(cacheKey)

  if (existing && now < existing.expiresAt) {
    return existing
  }

  const pending = inFlight.get(cacheKey)
  if (pending) {
    return pending
  }

  const promise = (async (): Promise<CachedHeadTags> => {
    try {
      const url = slug
        ? `${apiBaseUrl}/api/public/branding?slug=${encodeURIComponent(slug)}`
        : `${apiBaseUrl}/api/public/branding`

      const response = await fetch(url, {
        signal: AbortSignal.timeout(5_000),
        headers: { Accept: 'application/json' },
      })

      if (!response.ok) {
        console.warn('[Branding Plugin] API returned non-OK status:', response.status)
        const fallback = buildHeadTags(existing?.branding ?? DEFAULT_BRANDING, appType, FAILURE_TTL_MS)
        cache.set(cacheKey, fallback)
        return fallback
      }

      const data = await response.json()
      if (data.success && data.data) {
        const entry = buildHeadTags(data.data, appType, SUCCESS_TTL_MS)
        cache.set(cacheKey, entry)
        return entry
      }

      const fallback = buildHeadTags(existing?.branding ?? DEFAULT_BRANDING, appType, FAILURE_TTL_MS)
      cache.set(cacheKey, fallback)
      return fallback
    } catch (error) {
      console.error('[Branding Plugin] Failed to fetch branding:', error)
      const fallback = buildHeadTags(existing?.branding ?? DEFAULT_BRANDING, appType, FAILURE_TTL_MS)
      cache.set(cacheKey, fallback)
      return fallback
    } finally {
      inFlight.delete(cacheKey)
    }
  })()

  inFlight.set(cacheKey, promise)
  return promise
}
