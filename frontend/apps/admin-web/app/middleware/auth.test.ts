import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { RouteLocationNormalized } from 'vue-router'
import authMiddleware from './auth'

const mockNavigateTo = vi.fn()
vi.stubGlobal('navigateTo', mockNavigateTo)

const createError = vi.fn((e: { statusCode: number }) => Object.assign(new Error(), e))
vi.stubGlobal('createError', createError)

type User = { id: string; role: string; tenantId: string; permissions?: Record<string, Record<string, boolean>> }
const tenant = {
  tenantInfo: ref<{ id: string } | null>(null),
  groupClassesEnabled: ref(false),
  fetchTenantInfo: vi.fn()
}
vi.stubGlobal('useTenant', () => tenant)

const auth = {
  user: ref<User | null>(null),
  currentEmployee: ref<{ id: string } | null>(null),
  checkAuth: vi.fn()
}
vi.stubGlobal('useAuth', () => auth)

const route = (path: string) => ({
  path,
  fullPath: path,
  name: undefined,
  params: {},
  query: {},
  hash: '',
  matched: [],
  meta: {},
  redirectedFrom: undefined
}) as RouteLocationNormalized

const run = (path: string) => authMiddleware(route(path), route('/'))

// Client-side navigation verifies the session before rendering protected routes.
describe('auth middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.user.value = null
    auth.currentEmployee.value = null
  })

  it('does not verify or redirect during SSR (client hydration does that)', async () => {
    auth.checkAuth.mockResolvedValue(false)

    expect(await run('/members/123')).toBeUndefined()
    expect(auth.checkAuth).not.toHaveBeenCalled()
    expect(mockNavigateTo).not.toHaveBeenCalled()
  })

  describe('in the browser', () => {
    const user = (role: string, permissions?: User['permissions']): User => ({ id: 'u1', role, tenantId: 't1', permissions })

    beforeEach(() => {
      vi.stubGlobal('__TEST_CLIENT__', true)
      tenant.tenantInfo.value = null
      tenant.groupClassesEnabled.value = false
      tenant.fetchTenantInfo.mockImplementation(async () => {
        tenant.tenantInfo.value = { id: 't1' }
        tenant.groupClassesEnabled.value = true
      })
    })
    afterEach(() => vi.stubGlobal('__TEST_CLIENT__', undefined))

    it('redirects to /login without a session, and for a coach whose session check fails', async () => {
      auth.checkAuth.mockResolvedValue(false)
      await run('/members')
      auth.user.value = user('coach')
      await run('/members')

      expect(auth.checkAuth).toHaveBeenCalledTimes(2)
      expect(mockNavigateTo.mock.calls).toEqual([['/login'], ['/login']])
      expect(createError).not.toHaveBeenCalled()
    })

    it('lets an allowed page through, refuses another with 403 and sends staff home from /', async () => {
      auth.user.value = user('staff', { members: { read: true }, branches: { read: true } })

      expect(await run('/members')).toBeUndefined()
      expect(mockNavigateTo).not.toHaveBeenCalled()
      await expect(run('/admin/contract-templates')).rejects.toMatchObject({ statusCode: 403 })
      await expect(run('/payments')).rejects.toMatchObject({ statusCode: 403 })
      await run('/')
      expect(mockNavigateTo.mock.calls).toEqual([['/members']])
      expect(tenant.fetchTenantInfo).not.toHaveBeenCalled()
    })

    it('loads the tenant before judging /classes', async () => {
      auth.user.value = user('admin')

      expect(await run('/classes')).toBeUndefined()
      expect(tenant.fetchTenantInfo).toHaveBeenCalledTimes(1)
    })
  })
})
