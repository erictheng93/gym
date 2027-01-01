import { expect, it } from 'vitest'
import { mockFetchInstance } from '@test/setup'
import { usePtSessions } from './usePtSessions'

it('sends the result and the reason when a manager marks for the coach', async () => {
  await usePtSessions().markAttendance('session', false, '沒來')
  expect(mockFetchInstance.apiFetch).toHaveBeenLastCalledWith('/pt-sessions/session/attendance', {
    method: 'POST', body: { attended: false, reason: '沒來' }
  })
})

it('passes whole-group scope to the admin cancellation preview and confirmation', async () => {
  const { cancel } = usePtSessions()
  for (const preview of [true, false]) {
    await cancel('session', { wholeGroup: true, following: true, preview })
    expect(mockFetchInstance.apiFetch).toHaveBeenLastCalledWith('/pt-sessions/session/cancel', {
      method: 'POST', body: { wholeGroup: true, following: true, ...(preview ? { preview: true } : {}) }
    })
  }
})
