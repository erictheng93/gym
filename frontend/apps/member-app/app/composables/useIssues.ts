import { isRetryableError } from '@shared/composables/useOfflineSyncCore'
/**
 * useIssues composable
 * Handles issue reporting with offline caching
 */

import type { IssueType, IssueStatus } from '../schemas/issue.schema'
import { ISSUE_STATUS_COLORS } from '../schemas/issue.schema'
import { extractErrorMessage } from '../utils/apiHelpers'
import { deduplicateRequest } from '../utils/debounce'

// Cache settings
const CACHE_KEY_ISSUES = 'member:issues'
const CACHE_TTL = 5 * 60 * 1000 // 5 minutes

const ISSUE_TYPE_LABELS: Record<IssueType, string> = {
  EQUIPMENT: '設備問題',
  SERVICE: '服務問題',
  SUGGESTION: '意見建議',
  COMPLAINT: '客訴反映',
}

const ISSUE_TYPE_ICONS: Record<IssueType, string> = {
  EQUIPMENT: 'tool',
  SERVICE: 'users',
  SUGGESTION: 'lightbulb',
  COMPLAINT: 'alert-triangle',
}

// Inner SVG markup (static, trusted) + pastel tile per type, rendered via v-html
const ISSUE_TYPE_SVG: Record<IssueType, string> = {
  EQUIPMENT: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  SERVICE: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  SUGGESTION: '<line x1="9" y1="18" x2="15" y2="18"/><line x1="10" y1="22" x2="14" y2="22"/><path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14"/>',
  COMPLAINT: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
}
const ISSUE_TYPE_TILES: Record<IssueType, string> = {
  EQUIPMENT: 'sky',
  SERVICE: 'mint',
  SUGGESTION: 'peach',
  COMPLAINT: 'lavender',
}

// Reusable date formatter to avoid re-instantiating Intl.DateTimeFormat on each call
const issueDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

export interface IssueStatusLog {
  id: string
  fromStatus: IssueStatus | null
  toStatus: IssueStatus
  note: string | null
  handler: { id: string; name: string } | null
  createdAt: string
}

export interface Issue {
  id: string
  member_id: string
  branch_id: string
  type: IssueType
  title: string
  content: string
  attachments: Array<{ id: string; filename: string; type?: string }> | null
  status: IssueStatus
  assigned_to: string | null
  assigned_to_name?: string
  branch_name?: string
  resolution: string | null
  resolved_at: string | null
  /** Backend contract §4 (camelCase), oldest first; may be absent on older backends */
  statusHistory?: IssueStatusLog[]
  created_at: string
  updated_at: string
}

/** API returns camelCase wrapped as data.issue(s) (list rows carry branch{}); older shape is flat snake_case. Accept both. */
export function toIssue(raw: any): Issue {
  return {
    ...raw,
    created_at: raw.created_at ?? raw.createdAt,
    updated_at: raw.updated_at ?? raw.updatedAt ?? raw.created_at ?? raw.createdAt,
    resolved_at: raw.resolved_at ?? raw.resolvedAt ?? null,
    resolution: raw.resolution ?? null,
    assigned_to_name: raw.assigned_to_name ?? raw.assignedTo?.name,
    branch_name: raw.branch_name ?? raw.branch?.name,
  } as Issue
}

const unwrapIssues = (data: any): Issue[] =>
  (Array.isArray(data) ? data : data?.issues ?? []).map(toIssue)
const unwrapIssue = (data: any): Issue | undefined =>
  data ? toIssue(data.issue ?? data) : undefined

interface IssueResult {
  success: boolean
  message: string
  data?: Issue
}

type IssueUpdateResult = Omit<IssueResult, 'data'> & { data?: Partial<Issue> }

interface IssuesResponse {
  success: boolean
  data: Issue[] | { issues: Issue[] }
}

let fetchIssuesSeq = 0

export const useIssues = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader, member } = useMemberAuth()
  const { isOnline, getCache, setCache } = useOfflineSync()

  const issues = useState<Issue[]>('member_issues', () => [])
  const isLoading = useState('issues_loading', () => false)
  const isOfflineData = useState('issues_is_offline', () => false)

  /**
   * Fetch member's issues with optional filters
   */
  const fetchIssues = async (options?: {
    status?: IssueStatus
    type?: IssueType
    limit?: number
    offset?: number
  }) => {
    if (!member.value) return []

    const cacheKey = `${CACHE_KEY_ISSUES}:${member.value.id}:${JSON.stringify(options || {})}`

    return deduplicateRequest(cacheKey, async () => {
      const seq = ++fetchIssuesSeq
      isLoading.value = true
      isOfflineData.value = false

      try {
        // If offline, try cached data
        if (!isOnline.value) {
          const cached = await getCache<Issue[]>(cacheKey)
          if (cached) {
            if (seq === fetchIssuesSeq) {
              issues.value = cached
              isOfflineData.value = true
            }
            return cached
          }
          return []
        }

        const params = new URLSearchParams()
        if (options?.status) params.append('status', options.status)
        if (options?.type) params.append('type', options.type)
        if (options?.limit) params.append('limit', String(options.limit))
        if (options?.offset) params.append('offset', String(options.offset))

        const response = await sessionFetch<IssuesResponse>(`${apiUrl}/api/member/issues?${params}`, {
          headers: getAuthHeader(),
        })

        const list = response.success ? unwrapIssues(response.data) : []
        if (response.success) {
          if (seq === fetchIssuesSeq) {
            issues.value = list
          }
          await setCache(cacheKey, list, CACHE_TTL)
        }
        return list
      } catch (error) {
        if (!isRetryableError(error)) return []
        // Try cached data on network error
        const cached = await getCache<Issue[]>(cacheKey)
        if (cached) {
          if (seq === fetchIssuesSeq) {
            issues.value = cached
            isOfflineData.value = true
          }
          return cached
        }
        return []
      } finally {
        if (seq === fetchIssuesSeq) isLoading.value = false
      }
    })
  }

  /**
   * Get a single issue by ID
   */
  const getIssue = async (id: string): Promise<Issue | null> => {
    if (!member.value) return null

    return deduplicateRequest(`member:issue:${id}`, async () => {
      try {
        const response = await sessionFetch<{ success: boolean; data: Issue }>(
          `${apiUrl}/api/member/issues/${id}`,
          { headers: getAuthHeader() }
        )

        if (!response.success) return null
        return unwrapIssue(response.data) ?? null
      } catch {
        return null
      }
    })
  }

  /**
   * Submit a new issue
   */
  const createIssue = async (data: {
    type: IssueType
    title: string
    content: string
    branchId?: string
    attachments?: Array<{ id: string; filename: string; type?: string }>
  }): Promise<IssueResult> => {
    if (!member.value) {
      return { success: false, message: '請先登入' }
    }

    // Backend requires a branch; default to the member's home branch
    const branchId = data.branchId ?? member.value.branch_id
    if (!branchId) {
      return { success: false, message: '找不到所屬分店，請聯絡櫃台' }
    }

    try {
      const response = await sessionFetch<IssueResult>(`${apiUrl}/api/member/issues`, {
        method: 'POST',
        headers: getAuthHeader(),
        body: { ...data, branchId },
      })

      const issue = response.success ? unwrapIssue(response.data) : undefined
      if (issue) issues.value.unshift(issue)

      return { ...response, data: issue }
    } catch (error: unknown) {
      return {
        success: false,
        message: extractErrorMessage(error, '提交問題失敗'),
      }
    }
  }

  /**
   * Update an issue (only when status is SUBMITTED)
   */
  const updateIssue = async (
    id: string,
    data: {
      title?: string
      content?: string
      attachments?: Array<{ id: string; filename: string; type?: string }>
    }
  ): Promise<IssueUpdateResult> => {
    if (!member.value) {
      return { success: false, message: '請先登入' }
    }

    try {
      const response = await sessionFetch<IssueResult & { data?: { issue?: Partial<Issue> } }>(`${apiUrl}/api/member/issues/${id}`, {
        method: 'PUT',
        headers: getAuthHeader(),
        body: data,
      })

      // The reply holds only a few fields: normalizing it as a full issue would blank the dates
      const issue = response.success ? { ...data, ...(response.data?.issue ?? response.data) } : undefined
      if (issue) {
        const index = issues.value.findIndex(i => i.id === id)
        if (index !== -1) {
          issues.value[index] = { ...issues.value[index]!, ...issue }
        }
      }

      return { ...response, data: issue }
    } catch (error: unknown) {
      return {
        success: false,
        message: extractErrorMessage(error, '更新問題失敗'),
      }
    }
  }

  /**
   * Get status label
   */
  const getStatusLabel = (status: IssueStatus): string => {
    const labels: Record<IssueStatus, string> = {
      SUBMITTED: '已提交',
      IN_PROGRESS: '處理中',
      RESOLVED: '已解決',
      CLOSED: '已關閉',
    }
    return labels[status] || status
  }

  /**
   * Get status color
   */
  const getStatusColor = (status: IssueStatus): string => {
    return ISSUE_STATUS_COLORS[status] || 'muted'
  }

  /**
   * Get type label
   */
  const getTypeLabel = (type: IssueType): string => {
    return ISSUE_TYPE_LABELS[type] || type
  }

  /**
   * Get type icon
   */
  const getTypeIcon = (type: IssueType): string => {
    return ISSUE_TYPE_ICONS[type] || 'help-circle'
  }

  const getTypeSvg = (type: IssueType): string => ISSUE_TYPE_SVG[type] || ISSUE_TYPE_SVG.COMPLAINT
  const getTypeTile = (type: IssueType): string => ISSUE_TYPE_TILES[type] || 'sky'

  /**
   * Check if issue can be edited
   */
  const canEdit = (issue: Issue): boolean => {
    return issue.status === 'SUBMITTED'
  }

  /**
   * Format date for display
   */
  const formatDate = (dateStr: string): string => {
    if (!dateStr) return '—'
    const date = new Date(dateStr)
    return isNaN(date.getTime()) ? '—' : issueDateFormatter.format(date)
  }

  /**
   * Group issues by status in a single pass
   */
  const groupedIssues = computed(() => {
    const pending: Issue[] = []
    const resolved: Issue[] = []
    for (const i of issues.value) {
      if (i.status === 'SUBMITTED' || i.status === 'IN_PROGRESS') {
        pending.push(i)
      } else if (i.status === 'RESOLVED' || i.status === 'CLOSED') {
        resolved.push(i)
      }
    }
    return { pending, resolved }
  })

  const pendingIssues = computed(() => groupedIssues.value.pending)
  const resolvedIssues = computed(() => groupedIssues.value.resolved)

  return {
    issues,
    isLoading,
    isOfflineData,
    isOnline,
    pendingIssues,
    resolvedIssues,
    fetchIssues,
    getIssue,
    createIssue,
    updateIssue,
    getStatusLabel,
    getStatusColor,
    getTypeLabel,
    getTypeIcon,
    getTypeSvg,
    getTypeTile,
    canEdit,
    formatDate,
  }
}
