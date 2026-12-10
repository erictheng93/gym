export type CoachAttendance = { id: string; checkIn: string | null; checkOut: string | null; workHours: string | null }

// Same as admin-web useAttendance: wait at most 5 s, punch without GPS when denied or unavailable.
function punchLocation() {
  if (!globalThis.navigator?.geolocation) return Promise.resolve(undefined)
  return new Promise<{ latitude: number, longitude: number } | undefined>((resolve) => {
    navigator.geolocation.getCurrentPosition(({ coords }) => resolve({
      latitude: coords.latitude, longitude: coords.longitude
    }), () => resolve(undefined), { timeout: 5000 })
  })
}

export function useCoachAttendance() {
  const sessionFetch = useSessionFetch()
  const base = useRuntimeConfig().public.apiBaseUrl + '/api/coach/attendance'
  const { getAuthHeader } = useCoachAuth()
  const record = ref<CoachAttendance | null>(null)
  const request = async (path: string, options: NonNullable<Parameters<typeof sessionFetch>[1]> = {}) => {
    record.value = (await sessionFetch<{ data: CoachAttendance | null }>(base + path, { ...options, headers: getAuthHeader() })).data
  }
  const punch = async (path: string) => {
    const gps = await punchLocation()
    await request(path, { method: 'POST', body: gps ? { gps } : {} })
  }
  return {
    record,
    load: () => request('/today'),
    clockIn: () => punch('/clock-in'),
    clockOut: () => punch('/clock-out'),
  }
}
