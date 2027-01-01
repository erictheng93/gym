import { useFetch } from '~/composables/core/useFetch'

export interface StaffPtSession {
  id: string
  sessionDate: string
  startTime: string
  endTime: string
  branchName: string
  memberName: string
  coachName: string
  groupId: string | null
  groupSize: number
  groupCount: number
  planGroupSize: number
  status: 'BOOKED' | 'COMPLETED' | 'NO_SHOW' | 'CANCELLED'
  cancelReason: string | null
  attendanceMethod: 'QR' | 'MANUAL' | 'SIGNATURE' | null
  hasSignature: boolean
  countDeducted: boolean
  attendanceCorrected: boolean
  /** The gym's setting: whether a no-show is charged. */
  deductNoShow: boolean
}

export interface PtSignature {
  strokes: { x: number; y: number }[][]
  signedAt: string
}

export interface CancelPtOptions {
  reason?: string
  following?: boolean
  wholeGroup?: boolean
  preview?: boolean
}

export function usePtSessions() {
  const { apiFetch } = useFetch()
  return {
    list: (params: { from: string; to: string; branchId: string; status: string; page: number }) =>
      apiFetch<StaffPtSession[]>('/pt-sessions', { params }),
    signature: (id: string) => apiFetch<PtSignature>(`/pt-sessions/${id}/signature`),
    markAttendance: (id: string, attended: boolean, reason: string) =>
      apiFetch<{ id: string; status: StaffPtSession['status'] }>(`/pt-sessions/${id}/attendance`, { method: 'POST', body: { attended, reason } }),
    cancel: (id: string, options?: CancelPtOptions) =>
      apiFetch<{ dates: string[]; affected: number }>(`/pt-sessions/${id}/cancel`, {
        method: 'POST',
        body: {
          ...(options?.reason ? { reason: options.reason } : {}),
          ...(options?.following ? { following: true } : {}),
          ...(options?.wholeGroup ? { wholeGroup: true } : {}),
          ...(options?.preview ? { preview: true } : {})
        }
      })
  }
}
