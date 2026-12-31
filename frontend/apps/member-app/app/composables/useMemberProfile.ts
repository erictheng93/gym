/**
 * useMemberProfile composable
 * Full profile of the logged-in member: GET /api/member/me, PUT /api/member/me.
 * (There is no /api/member/profile route; the backend profile routes live at /me.)
 */

import { PROFILE_CACHE_TTL, profileCacheKey, toCurrentMember, tokenMemberId, type MemberMeResponse } from './useAuthSession'

export interface MemberProfile {
  id: string
  member_code: string
  full_name: string
  phone: string | null
  email: string | null
  gender: 'MALE' | 'FEMALE' | 'OTHER' | null
  birthday: string | null
  emergency_contact: string | null
  emergency_phone: string | null
  member_status: string
  join_date: string | null
  avatar: string | null
  branch: MemberMeResponse['data']['branch']
  support: { lineId: string; email: string; faq: Array<{ question: string; answer: string }> }
}

/**
 * Editable fields, in the form's snake_case. No phone or email: they are login
 * identifiers and need a code (useMemberAuth().sendPhoneVerification + changePhone,
 * sendEmailVerification + changeEmail); PUT refuses them.
 */
export interface MemberProfileUpdate {
  full_name?: string
  emergency_contact?: string
  emergency_phone?: string
}

const UPDATE_FIELD_MAP: Record<keyof MemberProfileUpdate, string> = {
  full_name: 'fullName',
  emergency_contact: 'emergencyContact',
  emergency_phone: 'emergencyPhone',
}

export function toMemberProfile(data: MemberMeResponse['data']): MemberProfile {
  const m = data.member
  return {
    id: m.id,
    member_code: m.memberCode,
    full_name: m.fullName,
    phone: m.phone,
    email: m.email,
    gender: m.gender,
    birthday: m.birthday,
    emergency_contact: m.emergencyContact,
    emergency_phone: m.emergencyPhone,
    member_status: m.status,
    join_date: m.joinDate,
    avatar: m.avatar,
    branch: data.branch,
    support: { lineId: '', email: '', faq: [], ...data.support },
  }
}

/** PUT body (camelCase, backend whitelist) with only the given fields. */
export function toProfileUpdateBody(updates: MemberProfileUpdate): Record<string, string> {
  const body: Record<string, string> = {}
  for (const [key, value] of Object.entries(updates) as [keyof MemberProfileUpdate, string | undefined][]) {
    if (value !== undefined) body[UPDATE_FIELD_MAP[key]] = value
  }
  return body
}

export const useMemberProfile = () => {
  const sessionFetch = useSessionFetch()
  const { setCache } = useOfflineSync()
  const { accessToken, refreshToken } = useAuthTokens()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader, member: sessionMember } = useMemberAuth()

  const profile = useState<MemberProfile | null>('member_profile', () => null)
  const isLoading = useState('member_profile_loading', () => false)
  // Values shown before the server confirms them; a reload must not put the old ones back
  const unsaved = useState<MemberProfileUpdate>('member_profile_unsaved', () => ({}))

  /** Load the profile. Throws on network/API errors. */
  const fetchProfile = async (): Promise<MemberProfile | null> => {
    isLoading.value = true
    try {
      const response = await sessionFetch<MemberMeResponse>(`${apiUrl}/api/member/me`, {
        headers: getAuthHeader(),
      })
      // Logged out or switched account while this was pending: don't show that member's data
      const token = refreshToken?.value || accessToken.value
      const owner = tokenMemberId(token)
      if (response.success && response.data?.member && response.data.member.id !== owner) return null
      profile.value = response.success && response.data?.member
        ? { ...toMemberProfile(response.data), ...unsaved.value }
        : null
      if (sessionMember && response.success && response.data?.member) {
        const current = toCurrentMember(response.data)
        sessionMember.value = unsaved.value.full_name ? { ...current, full_name: unsaved.value.full_name } : current
        const cacheKey = profileCacheKey(token)
        if (cacheKey) await setCache(cacheKey, current, PROFILE_CACHE_TTL)
      }
      return profile.value
    } finally {
      isLoading.value = false
    }
  }

  /**
   * Save the given fields. They show at once and go back if the write fails.
   * Throws on network/API errors (e.g. 400 EMAIL_TAKEN).
   */
  const updateProfile = async (updates: MemberProfileUpdate) => {
    const body = toProfileUpdateBody(updates)
    if (Object.keys(body).length === 0) return

    const before = profile.value && { ...profile.value }
    const nameBefore = sessionMember?.value?.full_name
    const rename = (name: string) => {
      if (sessionMember?.value) sessionMember.value = { ...sessionMember.value, full_name: name }
    }
    if (profile.value) Object.assign(profile.value, updates)
    if (updates.full_name) rename(updates.full_name)
    Object.assign(unsaved.value, updates)
    try {
      await sessionFetch(`${apiUrl}/api/member/me`, {
        method: 'PUT',
        headers: getAuthHeader(),
        body,
      })
    } catch (error) {
      for (const key of Object.keys(updates) as (keyof MemberProfileUpdate)[]) {
        if (before && profile.value?.[key] === updates[key]) Object.assign(profile.value!, { [key]: before[key] })
      }
      if (nameBefore && sessionMember?.value?.full_name === updates.full_name) rename(nameBefore)
      throw error
    } finally {
      unsaved.value = {}
    }
  }

  return { profile, isLoading, fetchProfile, updateProfile }
}
