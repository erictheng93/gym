import { useFetch } from '~/composables/core/useFetch'

export type IssueStatus = 'SUBMITTED' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED'

export interface IssueReport {
  id: string
  type: 'EQUIPMENT' | 'SERVICE' | 'SUGGESTION' | 'COMPLAINT'
  title: string
  status: IssueStatus
  createdAt: string
  member: { id: string; fullName: string; memberCode: string }
  branch: { id: string; name: string }
  assignedTo: { id: string; name: string } | null
}

export interface IssueReportDetail extends IssueReport {
  content: string
  resolution: string | null
  statusHistory: { id: string; fromStatus: IssueStatus | null; toStatus: IssueStatus; note: string | null; createdAt: string; handler: { id: string; name: string } | null }[]
}

export interface IssueReportUpdate {
  status?: IssueStatus
  assignedTo?: string | null
  reply?: string
}

export function useIssueReports() {
  const { apiFetch } = useFetch()
  return {
    list: (params: { status: string; branchId: string; page: number }) => apiFetch<IssueReport[]>('/issue-reports', { params }),
    get: (id: string) => apiFetch<IssueReportDetail>(`/issue-reports/${id}`),
    update: (id: string, body: IssueReportUpdate) => apiFetch(`/issue-reports/${id}`, { method: 'PATCH', body })
  }
}
