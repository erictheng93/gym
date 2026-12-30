import { afterEach, expect, it, vi } from 'vitest'
import auth from './auth'

const join = '00000000-0000-4000-8000-000000000100'
const visit = (path: string, query: Record<string, string> = {}) => auth({ path, query } as never, {} as never)
afterEach(() => {
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

it.each([false, true])('returns to the invitation after login, waiting for profile completion if needed (%s)', async complete => {
  const checkAuth = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
  vi.stubGlobal('useMemberAuth', () => ({ checkAuth }))
  const redirect = vi.fn()
  vi.stubGlobal('navigateTo', redirect)
  await visit('/bookings', { join, openExternalBrowser: '1' })
  expect(redirect).toHaveBeenCalledWith('/login')
  expect(sessionStorage.length).toBe(1)
  expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe(join)
  if (complete) await visit('/auth/complete-profile')
  expect(redirect).toHaveBeenCalledTimes(1)
  redirect.mockImplementation(() => expect(sessionStorage.length).toBe(0))
  await visit('/')
  expect(redirect).toHaveBeenLastCalledWith('/bookings?join=' + join)
  await visit('/')
  expect(redirect).toHaveBeenCalledTimes(2)
})

it('ignores a non-UUID invite instead of storing a destination URL', async () => {
  vi.stubGlobal('useMemberAuth', () => ({ checkAuth: async () => false }))
  await visit('/bookings', { join: 'https://example.com' })
  expect(sessionStorage.length).toBe(0)
})
