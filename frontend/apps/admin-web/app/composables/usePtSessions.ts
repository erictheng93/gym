import { useFetch } from '~/composables/core/useFetch'

export interface StaffPtSession {
  id: string
  sessionDate: string
  startTime: string
  endTime: string
  branchName: string
  memberName: string
  coachName: string
  status: 'BOOKED' | 'COMPLETED' | 'NO_SHOW' | 'CANCELLED'
  cancelReason: string | null
  attendanceMethod: 'QR' | 'MANUAL' | null
}

export function usePtSessions() {
  const { apiFetch } = useFetch()
  return {
    list: (params: { from: string; to: string; branchId: string; status: string; page: number }) =>
      apiFetch<StaffPtSession[]>('/pt-sessions', { params }),
    cancel: (id: string, reason?: string) => apiFetch(`/pt-sessions/${id}/cancel`, { method: 'POST', body: { reason } })
  }
}
