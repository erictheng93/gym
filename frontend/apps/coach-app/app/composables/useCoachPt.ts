export type TeachingBranch = { id: string; name: string }
export type CoachWeeklyHours = { dayOfWeek: number; startTime: string; endTime: string; branchId: string; branchName: string }
export type CoachPtSession = {
  id: string; branchName: string; memberId: string; memberName: string; sessionDate: string; startTime: string; endTime: string
  status: 'BOOKED' | 'COMPLETED' | 'NO_SHOW' | 'CANCELLED'; attendanceCorrectedAt: string | null
  attendanceMethod: 'QR' | 'MANUAL' | null
}

export function useCoachPt() {
  const sessionFetch = useSessionFetch()
  const base = useRuntimeConfig().public.apiBaseUrl + '/api/coach/pt'
  const { getAuthHeader } = useCoachAuth()
  const request = async <T>(path: string, options: NonNullable<Parameters<typeof sessionFetch>[1]> = {}) =>
    (await sessionFetch<{ data: T }>(base + path, { ...options, headers: getAuthHeader() })).data
  return {
    availability: () => request<{ weekly: CoachWeeklyHours[]; branches: TeachingBranch[]; timeOff: string[] }>('/availability'),
    saveHours: (weekly: CoachWeeklyHours[]) => request<{ affectedSessions: number }>('/availability', { method: 'PUT', body: { weekly: weekly.map(({ dayOfWeek, startTime, endTime, branchId }) => ({ dayOfWeek, startTime, endTime, branchId })) } }),
    addDayOff: (date: string) => request<{ affectedSessions: number }>('/time-off', { method: 'POST', body: { date } }),
    removeDayOff: (date: string) => request('/time-off/' + date, { method: 'DELETE' }),
    sessions: (from: string, to: string) => request<CoachPtSession[]>('/sessions', { query: { from, to } }),
    slots: (date: string) => request<{ date: string; startTime: string; branchId: string; branchName: string }[]>('/slots', { query: { from: date, to: date } }),
    book: (body: { memberId: string; sessionDate: string; startTime: string; contractId?: string; branchId?: string }) => request('/sessions', { method: 'POST', body }),
    attendance: (id: string, attended: boolean) => request('/sessions/' + id + '/attendance', { method: 'POST', body: { attended } }),
    cancel: (id: string, reason: string) => request('/sessions/' + id + '/cancel', { method: 'POST', body: { reason } }),
    qrToken: (id: string) => request<{ token: string; expiresAt: string; ttlSeconds: number }>('/sessions/' + id + '/qr-token'),
  }
}
