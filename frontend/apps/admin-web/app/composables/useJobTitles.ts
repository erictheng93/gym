import { useFetch } from '~/composables/core/useFetch'
import { useErrorHandler } from '~/composables/core/useErrorHandler'
import { MESSAGES } from '~/constants'
import { apiErrorMessage } from '~/utils/api-error'
import type { PermissionMatrix } from '~/composables/useEmployees'

// =============================================================================
// Wire format of the staff job-titles API (backend/src/routes/job-titles.ts):
// camelCase rows, tenant-scoped, sorted by name; no status / pagination.
// =============================================================================

export interface ApiJobTitle {
  id: string
  createdAt: string
  name: string
  code: string
  description: string | null
  level: number | null
  sort: number | null
  permissionsConfig: PermissionMatrix | null
  tenantId: string
}

/** Body of POST /api/job-titles (createJobTitleSchema); `code` is required (max 20 chars) */
export interface CreateJobTitleInput {
  name: string
  code: string
  description?: string
  level?: number
  sort?: number
  permissionsConfig?: PermissionMatrix
}

export type UpdateJobTitleInput = Partial<CreateJobTitleInput>

const MASTER_CACHE_TTL_MS = 60_000
const inFlightJobTitlesMap = new Map<string, Promise<void>>()
const inFlightSingleJobTitleMap = new Map<string, Promise<ApiJobTitle | null>>()
// Bumped by every successful job title write: a list read started before it must not write its result
let jobTitlesGeneration = 0

export const useJobTitles = () => {
  const { apiFetch } = useFetch()
  const { handleError } = useErrorHandler()
  const jobTitles = useState<ApiJobTitle[]>('job_titles', () => [])
  const isLoading = useState('job_titles_loading', () => false)
  const fetchedAt = useState<number>('job_titles_fetched_at', () => 0)

  /** After a successful write: the next read sends a fresh GET and reads already in flight are discarded */
  const invalidateJobTitleReads = () => {
    jobTitlesGeneration++
    inFlightJobTitlesMap.clear()
    inFlightSingleJobTitleMap.clear()
    fetchedAt.value = 0
    isLoading.value = false
  }

  const fetchJobTitles = async (force = false) => {
    if (!force && fetchedAt.value > 0 && Date.now() - fetchedAt.value < MASTER_CACHE_TTL_MS) {
      return
    }

    const existing = inFlightJobTitlesMap.get('all')
    if (!force && existing) {
      return existing
    }

    const generation = jobTitlesGeneration
    const promise = (async () => {
      isLoading.value = true
      try {
        const { data } = await apiFetch<ApiJobTitle[]>('/job-titles')
        if (generation !== jobTitlesGeneration) return // started before a write: stale
        jobTitles.value = data || []
        fetchedAt.value = Date.now()
      } catch (error) {
        if (generation !== jobTitlesGeneration) return
        handleError(error, {
          context: 'useJobTitles.fetchJobTitles',
          customMessage: MESSAGES.ERRORS.JOB_TITLE_FETCH_FAILED
        })
        jobTitles.value = []
        fetchedAt.value = 0
      } finally {
        if (inFlightJobTitlesMap.get('all') === promise) {
          inFlightJobTitlesMap.delete('all')
        }
        if (generation === jobTitlesGeneration) {
          isLoading.value = false
        }
      }
    })()

    inFlightJobTitlesMap.set('all', promise)
    return promise
  }

  const getJobTitle = async (id: string) => {
    const existing = inFlightSingleJobTitleMap.get(id)
    if (existing) return existing

    const generation = jobTitlesGeneration
    const promise = (async () => {
      try {
        const { data } = await apiFetch<ApiJobTitle>(`/job-titles/${id}`)
        return data ?? null
      } catch (error) {
        handleError(error, {
          context: 'useJobTitles.getJobTitle',
          customMessage: MESSAGES.ERRORS.JOB_TITLE_FETCH_FAILED
        })
        return null
      } finally {
        if (generation === jobTitlesGeneration) inFlightSingleJobTitleMap.delete(id)
      }
    })()

    inFlightSingleJobTitleMap.set(id, promise)
    return promise
  }

  /** Returns null on failure, after showing the backend's reason; never throws. */
  const createJobTitle = async (input: CreateJobTitleInput): Promise<ApiJobTitle | null> => {
    try {
      const { data } = await apiFetch<ApiJobTitle>('/job-titles', { method: 'POST', body: input })
      if (!data) throw new Error(MESSAGES.ERRORS.JOB_TITLE_CREATE_FAILED)
      invalidateJobTitleReads()
      return data
    } catch (error) {
      handleError(error, {
        context: 'useJobTitles.createJobTitle',
        customMessage: apiErrorMessage(error, MESSAGES.ERRORS.JOB_TITLE_CREATE_FAILED)
      })
      return null
    }
  }

  /** Returns null on failure, after showing the backend's reason; never throws. */
  const updateJobTitle = async (id: string, input: UpdateJobTitleInput): Promise<ApiJobTitle | null> => {
    try {
      const { data } = await apiFetch<ApiJobTitle>(`/job-titles/${id}`, { method: 'PATCH', body: input })
      if (!data) throw new Error(MESSAGES.ERRORS.JOB_TITLE_UPDATE_FAILED)
      invalidateJobTitleReads()
      return data
    } catch (error) {
      handleError(error, {
        context: 'useJobTitles.updateJobTitle',
        customMessage: apiErrorMessage(error, MESSAGES.ERRORS.JOB_TITLE_UPDATE_FAILED)
      })
      return null
    }
  }

  /** Returns false on failure (e.g. 403 for non-admins), after showing the backend's reason. */
  const deleteJobTitle = async (id: string): Promise<boolean> => {
    try {
      await apiFetch(`/job-titles/${id}`, { method: 'DELETE' })
      invalidateJobTitleReads()
      return true
    } catch (error) {
      handleError(error, {
        context: 'useJobTitles.deleteJobTitle',
        customMessage: apiErrorMessage(error, MESSAGES.ERRORS.JOB_TITLE_DELETE_FAILED)
      })
      return false
    }
  }

  return {
    jobTitles,
    isLoading,
    fetchJobTitles,
    getJobTitle,
    createJobTitle,
    updateJobTitle,
    deleteJobTitle
  }
}
