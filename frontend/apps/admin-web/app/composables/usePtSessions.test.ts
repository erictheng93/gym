import { expect, it } from 'vitest'
import { mockFetchInstance } from '@test/setup'
import { usePtSessions } from './usePtSessions'

it('passes whole-group scope to the admin cancellation preview and confirmation', async () => {
  const { cancel } = usePtSessions()
  for (const preview of [true, false]) {
    await cancel('session', { wholeGroup: true, following: true, preview })
    expect(mockFetchInstance.apiFetch).toHaveBeenLastCalledWith('/pt-sessions/session/cancel', {
      method: 'POST', body: { wholeGroup: true, following: true, ...(preview ? { preview: true } : {}) }
    })
  }
})
