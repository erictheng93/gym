import { useBranchRequest, type BranchMemberships } from '~/composables/useOtherBranches'
import { MESSAGES } from '~/constants'
import { useErrorHandler } from '~/composables/core/useErrorHandler'
import { useApi, CACHE_KEYS } from '~/composables/core/useApi'
import { useFetch } from '~/composables/core/useFetch'

// =============================================================================
// Wire format of the staff members API (backend/src/routes/members.ts)
// =============================================================================

export type MemberStatus = 'ACTIVE' | 'EXPIRED' | 'SUSPENDED' | 'BANNED' | 'INACTIVE'
export type MemberGender = 'MALE' | 'FEMALE' | 'OTHER'

/** A member row (MEMBER_RETURNING): camelCase */
export interface ApiMember {
  id: string
  memberCode: string
  fullName: string
  phone: string
  email: string | null
  gender: MemberGender | null
  birthday: string | null
  idNumber?: string | null
  address?: string | null
  emergencyContact: string | null
  emergencyPhone: string | null
  branchId: string
  salesPersonId: string | null
  status: MemberStatus
  joinDate: string | null
  tags: string[] | null
  notes?: string | null
  avatar?: string | null
  height: number | null
  createdAt?: string | null
  updatedAt?: string | null
}

/** Body of POST /api/members; field names match the backend zod schema exactly */
export interface MemberInput {
  fullName: string
  phone: string
  branchId: string
  email?: string | null
  status?: MemberStatus
  joinDate?: string
  salesPersonId?: string | null
  gender?: MemberGender | null
  birthday?: string | null
  idNumber?: string | null
  address?: string | null
  emergencyContact?: string | null
  emergencyPhone?: string | null
  height?: number | null
  tags?: string[]
  notes?: string | null
}

export type CoachAssignmentRole = 'PRIMARY' | 'SECONDARY'

/** An active row of GET /api/members/:id/coaches */
export interface ApiCoachAssignment {
  id: string
  coachId: string
  coachName: string
  role: CoachAssignmentRole
  assignedAt: string
}

export interface MemberListFilters {
  page?: number
  limit?: number
  /** name, member code, phone or email */
  search?: string
  branchId?: string
  status?: MemberStatus | ''
  missingPhone?: '1'
}

type ListResponse = { data?: ApiMember[]; pagination?: { total?: number } }

import type { Instructor } from './useClasses'
import { apiErrorMessage } from '~/utils/api-error'
import { compactQuery } from '~/utils/query'

// Only the latest fetchMembers call may write the shared list (#17): typing fast
// sends several searches, and a slower, older response must not overwrite a newer one.
let latestMembersFetch = 0
// owner.seq: a deduplicated call re-claims the list for its in-flight request (A → B → A).
// A successful write also bumps latestMembersFetch, so a list read started before it never writes.
const inFlightMembersMap = new Map<string, { promise: Promise<void>, owner: { seq: number } }>()
const inFlightMemberDetailMap = new Map<string, Promise<ApiMember | null>>()

export const useMembers = () => {
  const requestBranches = useBranchRequest<BranchMemberships>('members')
  const { handleError } = useErrorHandler()
  const { invalidateCache } = useApi()
  const { apiFetch } = useFetch()

  const members = useState<ApiMember[]>('members', () => [])
  const isLoading = useState('members_loading', () => false)
  const totalCount = useState('members_total', () => 0)

  /** After a successful write: the next read sends a fresh GET and reads already in flight are discarded */
  const invalidateMemberReads = () => {
    latestMembersFetch++
    inFlightMembersMap.clear()
    inFlightMemberDetailMap.clear()
    isLoading.value = false
  }

  const listMembers = async (filters: MemberListFilters) => {
    const response = await apiFetch<ApiMember[]>('/members', {
      params: compactQuery({ ...filters, sortBy: 'dateCreated', sortOrder: 'desc' })
    }) as unknown as ListResponse
    return { rows: response.data || [], total: Number(response.pagination?.total) || 0 }
  }

  const fetchMembers = async (filters: MemberListFilters = {}, force = false) => {
    const key = JSON.stringify(filters)
    const inFlight = inFlightMembersMap.get(key)
    if (!force && inFlight) {
      inFlight.owner.seq = ++latestMembersFetch
      isLoading.value = true
      return inFlight.promise
    }

    const owner = { seq: ++latestMembersFetch }
    const promise = (async () => {
      isLoading.value = true
      const { page = 1, limit = 20, ...rest } = filters

      try {
        const { rows, total } = await listMembers({ page, limit, ...rest })
        if (owner.seq !== latestMembersFetch) return // a newer fetch owns the list now
        members.value = rows
        totalCount.value = total
      } catch (error) {
        if (owner.seq !== latestMembersFetch) return
        handleError(error, {
          context: 'useMembers.fetchMembers',
          customMessage: MESSAGES.ERRORS.MEMBER_FETCH_FAILED
        })
      } finally {
        if (owner.seq === latestMembersFetch) isLoading.value = false
        if (inFlightMembersMap.get(key)?.owner === owner) inFlightMembersMap.delete(key)
      }
    })()

    inFlightMembersMap.set(key, { promise, owner })
    return promise
  }

  const fetchMemberOptions = async (search = '') => {
    try {
      return (await listMembers({ page: 1, limit: 20, search: search.trim() })).rows
    } catch (error) {
      handleError(error, { context: 'useMembers.fetchMemberOptions', customMessage: MESSAGES.ERRORS.MEMBER_FETCH_FAILED })
      return []
    }
  }

  /** Server-side search (name, code, phone, email) that leaves the shared list state alone */
  const searchMembers = async (search: string, limit = 5): Promise<ApiMember[]> => {
    const query = search.trim()
    if (!query) return []
    try {
      const { rows } = await listMembers({ search: query, limit, page: 1 })
      return rows
    } catch (error) {
      handleError(error, {
        context: 'useMembers.searchMembers',
        customMessage: MESSAGES.ERRORS.MEMBER_FETCH_FAILED
      })
      return []
    }
  }

  /** The member whose code is exactly `code` (case-insensitive), or null */
  const findMemberByCode = async (code: string): Promise<ApiMember | null> => {
    const wanted = code.trim().toLowerCase()
    if (!wanted) return null
    const rows = await searchMembers(code, 20)
    return rows.find(m => m.memberCode?.toLowerCase() === wanted) ?? null
  }

  const getMember = async (id: string): Promise<ApiMember | null> => {
    const existing = inFlightMemberDetailMap.get(id)
    if (existing) return existing

    const promise = (async () => {
      try {
        const { data } = await apiFetch<ApiMember>(`/members/${id}`)
        return data ?? null
      } catch (error) {
        handleError(error, {
          context: 'useMembers.getMember',
          customMessage: apiErrorMessage(error, MESSAGES.ERRORS.MEMBER_FETCH_FAILED)
        })
        return null
      } finally {
        inFlightMemberDetailMap.delete(id)
      }
    })()

    inFlightMemberDetailMap.set(id, promise)
    return promise
  }

  /** Returns the created member, or null after showing the backend's reason */
  const createMember = async (input: MemberInput): Promise<ApiMember | null> => {
    try {
      const { data } = await apiFetch<ApiMember>('/members', { method: 'POST', body: input })
      if (!data) throw new Error(MESSAGES.ERRORS.MEMBER_CREATE_FAILED)
      invalidateCache([CACHE_KEYS.MEMBERS])
      invalidateMemberReads()
      return data
    } catch (error) {
      handleError(error, {
        context: 'useMembers.createMember',
        customMessage: apiErrorMessage(error, MESSAGES.ERRORS.MEMBER_CREATE_FAILED)
      })
      return null
    }
  }

  /** Returns the updated member, or null after showing the backend's reason */
  const updateMember = async (
    id: string,
    patch: Partial<MemberInput>,
    options: { showToast?: boolean } = {}
  ): Promise<ApiMember | null> => {
    try {
      const { data } = await apiFetch<ApiMember>(`/members/${id}`, { method: 'PATCH', body: patch })
      if (!data) throw new Error(MESSAGES.ERRORS.MEMBER_UPDATE_FAILED)
      invalidateCache([CACHE_KEYS.MEMBERS])
      invalidateMemberReads()
      return data
    } catch (error) {
      handleError(error, {
        context: 'useMembers.updateMember',
        customMessage: apiErrorMessage(error, MESSAGES.ERRORS.MEMBER_UPDATE_FAILED),
        showToast: options.showToast ?? true
      })
      return null
    }
  }

  /**
   * Sets the status of several members (PATCH /members/:id each, there is no bulk route).
   * Returns how many were actually updated; failures are logged, not toasted one by one.
   */
  const updateMembersStatus = async (ids: string[], status: MemberStatus) => {
    const results = await Promise.all(ids.map(id => updateMember(id, { status }, { showToast: false })))
    const updated = results.filter(Boolean).length
    return { updated, failed: ids.length - updated }
  }

  /** DELETE /members/:id archives the member (status SUSPENDED). Returns false after showing why. */
  const deleteMember = async (id: string, options: { showToast?: boolean } = {}): Promise<boolean> => {
    try {
      await apiFetch(`/members/${id}`, { method: 'DELETE' })
      invalidateCache([CACHE_KEYS.MEMBERS, CACHE_KEYS.CONTRACTS])
      invalidateMemberReads()
      return true
    } catch (error) {
      handleError(error, {
        context: 'useMembers.deleteMember',
        customMessage: apiErrorMessage(error, MESSAGES.ERRORS.MEMBER_DELETE_FAILED),
        showToast: options.showToast ?? true
      })
      return false
    }
  }

  const fetchMemberInstructors = async (memberId: string): Promise<Instructor[]> => {
    try {
      const { data } = await apiFetch<Instructor[]>(`/members/${memberId}/instructors`)
      return data || []
    } catch (error) {
      handleError(error, { context: 'useMembers.fetchMemberInstructors', customMessage: apiErrorMessage(error, '無法載入教練名單') })
      return []
    }
  }

  /** null = the read failed, which is not the same as having no coach */
  const fetchMemberCoaches = async (memberId: string): Promise<ApiCoachAssignment[] | null> => {
    try {
      const { data } = await apiFetch<ApiCoachAssignment[]>(`/members/${memberId}/coaches`)
      return data || []
    } catch (error) {
      handleError(error, { context: 'useMembers.fetchMemberCoaches', customMessage: apiErrorMessage(error, '無法載入指派教練') })
      return null
    }
  }

  /** Returns false after showing the backend's reason (e.g. the member already has a primary coach) */
  const assignCoach = async (memberId: string, input: { coachId: string; role: CoachAssignmentRole }): Promise<boolean> => {
    try {
      await apiFetch(`/members/${memberId}/coaches`, { method: 'POST', body: input })
      return true
    } catch (error) {
      handleError(error, { context: 'useMembers.assignCoach', customMessage: apiErrorMessage(error, '指派教練失敗') })
      return false
    }
  }

  const unassignCoach = async (memberId: string, assignmentId: string): Promise<boolean> => {
    try {
      await apiFetch(`/members/${memberId}/coaches/${assignmentId}`, { method: 'DELETE' })
      return true
    } catch (error) {
      handleError(error, { context: 'useMembers.unassignCoach', customMessage: apiErrorMessage(error, '解除指派失敗') })
      return false
    }
  }

  return {
    members,
    isLoading,
    totalCount,
    fetchMembers,
    fetchMemberOptions,
    searchMembers,
    findMemberByCode,
    getMember,
    createMember,
    updateMember,
    getMemberBranches: (id: string) => requestBranches(id),
    updateMemberBranches: (id: string, branchIds: string[]) => requestBranches(id, { branchIds }),
    updateMembersStatus,
    deleteMember,
    fetchMemberInstructors,
    fetchMemberCoaches,
    assignCoach,
    unassignCoach
  }
}
