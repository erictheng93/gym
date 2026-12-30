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

export interface CancelPtOptions {
  reason?: string
  following?: boolean
  preview?: boolean
}

export function usePtSessions() {
  const { apiFetch } = useFetch()
  return {
    list: (params: { from: string; to: string; branchId: string; status: string; page: number }) =>
      apiFetch<StaffPtSession[]>('/pt-sessions', { params }),
    cancel: (id: string, options?: CancelPtOptions) =>
      apiFetch<{ dates: string[] }>(`/pt-sessions/${id}/cancel`, {
        method: 'POST',
        body: {
          ...(options?.reason ? { reason: options.reason } : {}),
          ...(options?.following ? { following: true } : {}),
          ...(options?.preview ? { preview: true } : {})
        }
      })
  }
}
