import { isRetryableError } from '@shared/composables/useOfflineSyncCore'
/**
 * useAuthSession - Member Session State Composable
 *
 * Manages the current member's profile and session state.
 * Handles fetching member data from the API.
 */

import { toLocalDateString } from '@gym-nexus/shared/utils'
import type { OpeningHours } from '../utils/opening-hours'
import type { ActiveContractSummary, CurrentMember } from '../types/auth'

/** GET /api/member/me (backend/src/routes/member-profile.ts) */
export interface MemberMeResponse {
  success: boolean
  data: {
    member: {
      group_classes_enabled?: boolean
      id: string
      memberCode: string
      fullName: string
      phone: string | null
      email: string | null
      gender: 'MALE' | 'FEMALE' | 'OTHER' | null
      birthday: string | null
      address: string | null
      emergencyContact: string | null
      emergencyPhone: string | null
      status: CurrentMember['member_status']
      joinDate: string | null
      avatar: string | null
      height: number | null
      hasPassword: boolean
    }
    branch: { id: string; name: string; address: string | null; phone: string | null; openingHours?: OpeningHours | null } | null
    /** Missing from a backend older than decision 114 */
    support?: { lineId: string; email: string; faq?: Array<{ question: string; answer: string }> }
    contracts: Array<{
      id: string
      contractNo: string
      status: 'ACTIVE' | 'PAUSED'
      startDate: string
      endDate: string | null
      remainingCounts: number | null
      plan: { id: string | null; name: string | null; type: 'TIME_BASED' | 'COUNT_BASED' | null } | null
    }>
  }
}

/** Map the /me payload to the session's CurrentMember. */
export function toCurrentMember(data: MemberMeResponse['data'], today = toLocalDateString()): CurrentMember {
  // Prefer the contract valid today: /me also lists an activated future renewal,
  // which the booking endpoint rejects. Any ACTIVE one still shows when none is current.
  const actives = data.contracts?.filter(c => c.status === 'ACTIVE') ?? []
  const active = actives.find(c => c.startDate <= today && (!c.endDate || c.endDate >= today || c.plan?.type === 'COUNT_BASED')) ?? actives[0]
  const activeContract: ActiveContractSummary | null = active
    ? {
        id: active.id,
        contract_no: active.contractNo,
        contract_status: active.status,
        start_date: active.startDate,
        end_date: active.endDate,
        remaining_counts: active.remainingCounts,
        plan: active.plan ? { name: active.plan.name, plan_type: active.plan.type } : null,
      }
    : null

  return {
    id: data.member.id,
    group_classes_enabled: data.member.group_classes_enabled,
    member_code: data.member.memberCode,
    full_name: data.member.fullName,
    phone: data.member.phone,
    email: data.member.email,
    branch_id: data.branch?.id ?? null,
    branch_name: data.branch?.name ?? null,
    member_status: data.member.status,
    activeContract,
  }
}

function tokenClaims(token: string | null | undefined) {
  if (!token) return null
  try {
    return JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')))
  } catch {
    return null
  }
}

/** Member id (`sub`) a token was issued to, or null. */
export function tokenMemberId(token: string | null | undefined): string | null {
  const sub = tokenClaims(token)?.sub
  return typeof sub === 'string' ? sub : null
}

export function profileCacheKey(token: string | null | undefined) {
  const claims = tokenClaims(token)
  if (typeof claims?.sub !== 'string' || !(claims.exp > Date.now() / 1000)) return null
  return `member:profile:${claims.sub}:${claims.tokenVersion ?? 0}`
}

export const PROFILE_CACHE_TTL = 24 * 60 * 60 * 1000

let inFlightFetchMemberPromise: Promise<boolean> | null = null

export const useAuthSession = () => {
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const sessionFetch = useSessionFetch()
  const { accessToken, refreshToken } = useAuthTokens()
  const { getCache, setCache, deleteCache } = useOfflineSync()

  const member = useState<CurrentMember | null>('current_member', () => null)
  const isAuthenticated = computed(() => !!member.value)
  const isLoading = useState('member_auth_loading', () => false)
  // Track if initial auth check is in progress (prevents content flash)
  const isAuthChecking = useState('member_auth_checking', () => true)

  /**
   * Get the active contract from member
   */
  const activeContract = computed(() => member.value?.activeContract ?? null)

  /**
   * Get member display name
   */
  const displayName = computed(() => member.value?.full_name ?? '會員')

  /**
   * Get member status
   */
  const memberStatus = computed(() => member.value?.member_status ?? null)

  /**
   * Fetch current member profile
   * @param token - Optional token to use instead of reading from cookie
   */
  const fetchMember = async (token?: string): Promise<boolean> => {
    const authToken = token || accessToken.value
    const cacheKey = profileCacheKey(token || refreshToken?.value || authToken)
    if (!authToken && !refreshToken?.value) {
      member.value = null
      return false
    }

    // Reuse in-flight promise when using default ambient token without retry
    if (!token && inFlightFetchMemberPromise) {
      return inFlightFetchMemberPromise
    }

    const promise = (async (): Promise<boolean> => {
      try {
        const response = await sessionFetch<MemberMeResponse>(`${apiUrl}/api/member/me`, {
          headers: authToken ? { 'X-Member-Token': authToken } : {},
        })

        if (response.success && response.data?.member) {
          const profile = toCurrentMember(response.data)
          member.value = profile
          if (cacheKey) await setCache(cacheKey, profile, PROFILE_CACHE_TTL)
          return true
        } else {
          member.value = null
          return false
        }
      } catch (error) {
        if (cacheKey && isRetryableError(error)) {
          member.value = await getCache<CurrentMember>(cacheKey)
          return !!member.value
        }
        if (cacheKey) await deleteCache(cacheKey)
        member.value = null
        return false
      } finally {
        if (!token) {
          inFlightFetchMemberPromise = null
        }
      }
    })()

    if (!token) {
      inFlightFetchMemberPromise = promise
    }

    return promise
  }

  /**
   * Clear session state
   */
  const clearSession = () => {
    member.value = null
  }

  /**
   * Set loading state
   */
  const setLoading = (loading: boolean) => {
    isLoading.value = loading
  }

  /**
   * Set auth checking state (for initial auth check)
   */
  const setAuthChecking = (checking: boolean) => {
    isAuthChecking.value = checking
  }

  /**
   * Update member data (for profile updates)
   */
  const updateMemberData = (updates: Partial<CurrentMember>) => {
    if (member.value) {
      member.value = { ...member.value, ...updates }
    }
  }

  return {
    // Reactive state
    member,
    isAuthenticated,
    isLoading,
    isAuthChecking,
    activeContract,
    displayName,
    memberStatus,

    // Actions
    fetchMember,
    clearSession,
    setLoading,
    setAuthChecking,
    updateMemberData,
  }
}
