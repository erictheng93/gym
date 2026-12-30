export type TeachingBranch = { id: string; name: string }
export type CoachWeeklyHours = { dayOfWeek: number; startTime: string; endTime: string; branchId: string; branchName: string }
export type CoachPtSession = {
  id: string; branchName: string; memberId: string; memberName: string; sessionDate: string; startTime: string; endTime: string
  status: 'BOOKED' | 'COMPLETED' | 'NO_SHOW' | 'CANCELLED'; attendanceCorrectedAt: string | null
  groupId: string | null; groupSize: number; groupCount: number
  attendanceMethod: 'QR' | 'MANUAL' | 'SIGNATURE' | null
}
export type Stroke = { x: number; y: number }[]
/** A field left out of a save keeps its value; an empty string clears it. */
export type LessonRecord = {
  warmup: string | null; main: Record<string, unknown> | null; cooldown: string | null
  member_condition: string | null; coach_notes: string | null; next_plan: string | null
}
type PtBooking = {
  memberId: string; startTime: string; branchId?: string; contractId?: string
  groupSize?: number; partnerIds?: string[]
}
export type RecurringPt = PtBooking & { dates: string[] }
export type RecurringPtResult = {
  created: { id: string; date: string }[]
  skipped: { date: string; code: string; error: string }[]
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
    book: (body: PtBooking & { sessionDate: string; groupId?: string }) => request('/sessions', { method: 'POST', body }),
    bookRecurring: (body: RecurringPt, preview: boolean) =>
      request<RecurringPtResult>('/sessions/recurring', { method: 'POST', body: { ...body, preview } }),
    attendance: (id: string, attended: boolean, reason?: string) =>
      request('/sessions/' + id + '/attendance', { method: 'POST', body: { attended, reason } }),
    sign: (id: string, strokes: Stroke[]) =>
      request<Pick<CoachPtSession, 'attendanceMethod'>>('/sessions/' + id + '/signature', { method: 'POST', body: { strokes } }),
    record: (id: string) => request<LessonRecord | null>('/sessions/' + id + '/record'),
    saveRecord: (id: string, body: Partial<LessonRecord>) => request<LessonRecord>('/sessions/' + id + '/record', { method: 'PUT', body }),
    cancel: (id: string, reason: string, options?: { following?: boolean; preview?: boolean; wholeGroup?: boolean }) =>
      request<{ dates: string[]; affected: number }>('/sessions/' + id + '/cancel', {
        method: 'POST',
        body: { reason, ...options },
      }),
    qrToken: (id: string) => request<{ token: string; expiresAt: string; ttlSeconds: number }>('/sessions/' + id + '/qr-token'),
  }
}
