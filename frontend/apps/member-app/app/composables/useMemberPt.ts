import type { Booking } from './useBookings'

interface PtSession {
  id: string
  coachName: string
  branchName: string
  status: 'BOOKED' | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW'
  sessionDate: string
  startTime: string
  endTime: string
  createdAt: string
  cancelBeforeHours: number
}
export interface PtCoach { id: string; name: string }
export interface PtSlot { date: string; startTime: string; branchId: string; branchName: string; slotRevision: string }
export interface PtAttendance {
  status: 'COMPLETED'
  alreadyAttended: boolean
  session: { coachName: string; sessionDate: string; startTime: string }
  remainingCounts: number | null
}

export function toPtBooking(s: PtSession, memberId: string): Booking {
  return {
    kind: 'pt', id: s.id, session_id: s.id, member_id: memberId, booked_at: s.createdAt,
    session_date: s.sessionDate, start_time: s.startTime.slice(0, 5), end_time: s.endTime.slice(0, 5),
    booking_status: s.status === 'BOOKED' ? 'CONFIRMED' : s.status === 'COMPLETED' ? 'ATTENDED' : s.status,
    branch_name: s.branchName, instructor_name: s.coachName, class_name: '一對一教練課', cancel_before_hours: s.cancelBeforeHours,
  }
}

export function useMemberPt() {
  const sessionFetch = useSessionFetch()
  const base = useRuntimeConfig().public.apiBaseUrl + '/api/member/pt'
  const { getAuthHeader } = useMemberAuth()
  const request = async <T>(path: string, options: { method?: 'POST'; query?: Record<string, string>; body?: object } = {}) => {
    const response = await sessionFetch<{ data: T }>(base + path, { headers: getAuthHeader(), ...options })
    return response.data
  }
  return {
    coaches: () => request<PtCoach[]>('/coaches'),
    slots: (coachId: string, date: string) => request<PtSlot[]>('/coaches/' + coachId + '/slots', { query: { from: date, to: date } }),
    sessions: () => request<PtSession[]>('/sessions'),
    book: (body: { coachId: string; sessionDate: string; startTime: string; slotRevision?: string; contractId?: string }) =>
      request('/sessions', { method: 'POST', body }),
    cancel: (id: string) => request('/sessions/' + id + '/cancel', { method: 'POST' }),
    attend: (token: string) => request<PtAttendance>('/attend', { method: 'POST', body: { token } }),
  }
}
