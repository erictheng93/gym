/**
 * 課程管理 Composable
 *
 * Mirrors the staff classes API (backend/src/routes/classes.ts), camelCase:
 * - GET    /api/classes?branchId=      full list (no paging/search), instructor + branch joined
 * - GET    /api/classes/:id            class + weekly `schedules`
 * - POST   /api/classes                create
 * - PATCH  /api/classes/:id            partial update (no defaults are re-applied)
 * - GET    /api/classes/:id/sessions   sessions in [startDate, endDate]
 * - POST   /api/classes/:id/sessions   generate weeks or add a single session
 * - PATCH  /api/classes/:id/sessions/:sessionId   substitute or cancel
 * - POST   /api/classes/schedules      add a weekly time slot
 * - PATCH  /api/classes/schedules/:id  edit, deactivate or reactivate a slot; answers { kept, skipped }
 *
 * There is no DELETE on the backend, so none is offered.
 */

import { useFetch } from '~/composables/core/useFetch'
import { useErrorHandler } from '~/composables/core/useErrorHandler'
import { CLASS_CATEGORIES, CLASS_CATEGORY_LABELS, type ClassCategoryCode } from '@gym-nexus/shared/utils'
export { CLASS_CATEGORIES, CLASS_CATEGORY_LABELS }
export type { ClassCategoryCode }
export type DifficultyLevel = 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED'
export type SessionStatus = 'SCHEDULED' | 'CANCELLED' | 'COMPLETED'


export const getCategoryLabel = (category: string | null | undefined) =>
  category ? (CLASS_CATEGORY_LABELS[category as ClassCategoryCode] ?? category) : '—'

/** A class as GET /api/classes returns it */
export interface ApiClass {
  id: string
  status: string | null
  createdAt: string | null
  updatedAt: string | null
  name: string
  description: string | null
  durationMinutes: number
  maxCapacity: number
  instructorId: string | null
  branchId: string
  category: ClassCategoryCode | null
  difficultyLevel: DifficultyLevel | null
  imageUrl: string | null
  isActive: boolean | null
  requiresCount: boolean | null
  countDeduction: number | null
  nonCancellable: boolean
  /** Left-joined: every field is null when the class has no instructor */
  instructor: { id: string | null; fullName: string | null } | null
  branch: { id: string | null; name: string | null } | null
}

/** A weekly time slot (GET /api/classes/:id → schedules[]) */
export interface ClassScheduleSlot {
  instructorId?: string | null
  validFrom?: string | null
  validUntil?: string | null
  id: string
  /** 0 = Sunday … 6 = Saturday */
  dayOfWeek: number
  /** HH:MM:SS */
  startTime: string
  endTime: string
  room: string | null
  maxCapacity: number | null
  isRecurring: boolean | null
  status: string | null
}

export interface ApiClassDetail extends ApiClass {
  schedules: ClassScheduleSlot[]
}

/** GET /api/classes/:id/sessions item */
export interface ApiClassSession {
  id: string
  classId: string
  branchId: string
  scheduleId: string | null
  instructorId: string | null
  sessionDate: string
  startTime: string
  endTime: string
  room: string | null
  maxCapacity: number
  currentCount: number | null
  waitlistCount: number | null
  sessionStatus: SessionStatus | null
  cancelledReason: string | null
  instructor: { id: string | null; fullName: string | null } | null
}

/** Body of POST /api/classes / PATCH /api/classes/:id; names match the backend zod schema */
export interface ClassInput {
  name: string
  branchId: string
  description?: string | null
  durationMinutes: number
  maxCapacity: number
  instructorId?: string | null
  /** null clears it (未分類) */
  category?: ClassCategoryCode | null
  difficultyLevel: DifficultyLevel
  imageUrl?: string | null
  requiresCount?: boolean
  countDeduction?: number
  nonCancellable?: boolean
}

/** Body of POST /api/classes/schedules */
export interface ClassScheduleInput {
  classId: string
  branchId: string
  instructorId?: string | null
  dayOfWeek: number
  /** HH:MM */
  startTime: string
  endTime: string
  room?: string | null
  maxCapacity?: number | null
  validFrom?: string | null
  validUntil?: string | null
}

export interface ClassListFilters {
  branchId?: string
  /** Client-side: the backend list has no search */
  search?: string
  category?: ClassCategoryCode | ''
  difficulty?: DifficultyLevel | ''
}

import { apiErrorMessage } from '~/utils/api-error'

let latestClassesSeq = 0

/** Apply the filters the backend list does not support */
export const filterClasses = (rows: ApiClass[], filters: ClassListFilters = {}) => {
  const term = filters.search?.trim().toLowerCase()
  return rows.filter(row =>
    (!filters.category || row.category === filters.category) &&
    (!filters.difficulty || row.difficultyLevel === filters.difficulty) &&
    (!term || row.name.toLowerCase().includes(term) || (row.description ?? '').toLowerCase().includes(term))
  )
}

export type ActionResult<T = void> = { ok: true; data: T } | { ok: false; error: string }

export type SkippedSession = { sessionDate: string, startTime: string, reason: string }
/** A future session left as it was because it has bookings or a waitlist (decision 87) */
export type KeptSession = { id: string, sessionDate: string, startTime: string, bookedCount: number, waitlistCount: number }
/** A schedule edit's skipped entry also says where the untouched session still is */
export type ScheduleSkip = SkippedSession & { sessionId: string, fromDate: string, fromStartTime: string }
export type ScheduleChanges = { kept: KeptSession[], skipped: ScheduleSkip[], cancelled: Array<{ id: string, sessionDate: string, startTime: string }> }

export interface Instructor { id: string; fullName: string; jobTitle: string }
export interface PendingLesson {
  id: string
  type: 'GROUP' | 'PT'
  classId: string | null
  title: string
  memberName: string | null
  coachId: string
  coachName: string
  branchId: string
  branchName: string
  sessionDate: string
  startTime: string
  endTime: string
}

export const useClasses = () => {
  const { apiFetch } = useFetch()
  const { handleError } = useErrorHandler()

  const allClasses = useState<ApiClass[]>('classes_all', () => [])
  const isLoading = useState('classes_loading', () => false)
  const loadedBranch = useState('classes_branch', () => '')

  async function fetchList<T>(path: string, params: Record<string, string | undefined>, message: string, onFailure?: () => void): Promise<T[]> {
    try {
      return (await apiFetch<T[]>(path, { params })).data ?? []
    } catch (error) {
      onFailure?.()
      handleError(error, { context: path, customMessage: apiErrorMessage(error, message) })
      return []
    }
  }

  /** Load the tenant's classes (optionally one branch) */
  const fetchClasses = async (branchId?: string) => {
    const seq = ++latestClassesSeq
    isLoading.value = true
    try {
      const response = await apiFetch<ApiClass[]>('/classes', { params: { branchId } })
      if (seq !== latestClassesSeq) return
      allClasses.value = response.data ?? []
      loadedBranch.value = branchId ?? ''
    } catch (error) {
      if (seq !== latestClassesSeq) return
      // Rows of another branch must not pose as this one
      if (loadedBranch.value !== (branchId ?? '')) allClasses.value = []
      handleError(error, { context: 'useClasses.fetchClasses', customMessage: '載入課程資料失敗' })
    } finally {
      if (seq === latestClassesSeq) isLoading.value = false
    }
  }

  /** Class with its weekly schedule; null (after showing an error) when it cannot be loaded */
  const getClass = async (id: string): Promise<ApiClassDetail | null> => {
    try {
      const response = await apiFetch<ApiClassDetail>(`/classes/${id}`)
      return response.data ?? null
    } catch (error) {
      handleError(error, { context: 'useClasses.getClass', customMessage: '載入課程資料失敗' })
      return null
    }
  }

  const createClass = async (input: ClassInput): Promise<ActionResult<ApiClass>> => {
    try {
      const response = await apiFetch<ApiClass>('/classes', { method: 'POST', body: input })
      if (!response.data) return { ok: false, error: '建立課程失敗' }
      return { ok: true, data: response.data }
    } catch (error) {
      return { ok: false, error: apiErrorMessage(error, '建立課程失敗') }
    }
  }

  const updateClass = async (id: string, input: Partial<ClassInput>): Promise<ActionResult<ApiClass>> => {
    try {
      const response = await apiFetch<ApiClass>(`/classes/${id}`, { method: 'PATCH', body: input })
      if (!response.data) return { ok: false, error: '更新課程失敗' }
      return { ok: true, data: response.data }
    } catch (error) {
      return { ok: false, error: apiErrorMessage(error, '更新課程失敗') }
    }
  }

  /** Sessions of one class between two YYYY-MM-DD dates (backend default: today + 14 days) */
  const fetchSessions = async (classId: string, startDate?: string, endDate?: string): Promise<ApiClassSession[] | null> => {
    try {
      const response = await apiFetch<ApiClassSession[]>(`/classes/${classId}/sessions`, { params: { startDate, endDate } })
      return response.data ?? []
    } catch (error) {
      handleError(error, { context: 'useClasses.fetchSessions', customMessage: '載入課程場次失敗' })
      return null
    }
  }

  /** An edit also reports the sessions it kept and the dates it skipped */
  const saveSchedule = async (input: Partial<ClassScheduleInput> & { status?: 'active' | 'inactive' }, id?: string): Promise<ActionResult<ScheduleChanges>> => {
    try {
      const path = '/classes/schedules' + (id ? '/' + id : '')
      const result = await apiFetch(path, { method: id ? 'PATCH' : 'POST', body: input })
      const { kept = [], skipped = [], cancelled = [] } = result as typeof result & Partial<ScheduleChanges>
      return { ok: true, data: { kept, skipped, cancelled } }
    } catch (error) {
      return { ok: false, error: apiErrorMessage(error, '儲存排程失敗') }
    }
  }

  return {
    allClasses,
    isLoading,
    fetchClasses,
    fetchInstructors: (branchId: string, onFailure?: () => void) =>
      fetchList<Instructor>('/classes/instructors', { branchId }, '無法載入教練名單', onFailure),
    fetchPendingLessons: (coachId?: string) => fetchList<PendingLesson>('/classes/pending-lessons', { coachId }, '無法載入待處理課程'),
    getClass,
    createClass,
    updateClass,
    fetchSessions,
    createSchedule: saveSchedule,
    saveSchedule,
    async saveSessions(classId: string, body: object, sessionId?: string): Promise<ActionResult<{ count: number, skipped: SkippedSession[] }>> {
      try {
        const path = `/classes/${classId}/sessions` + (sessionId ? '/' + sessionId : '')
        const result = await apiFetch<ApiClassSession[]>(path, { method: sessionId ? 'PATCH' : 'POST', body })
        const { skipped = [] } = result as typeof result & { skipped?: SkippedSession[] }
        return { ok: true, data: { count: result.data?.length ?? 0, skipped } }
      } catch (error) {
        return { ok: false, error: apiErrorMessage(error, '更新場次失敗') }
      }
    }
  }
}
