import { pendingPtInvite, ptInvitePath, savePtInvite } from '../utils/ptInvite'

export default defineNuxtRouteMiddleware(async (to) => {
  // 不需要驗證的頁面
  const publicPages = ['/login']
  if (publicPages.includes(to.path)) {
    return
  }

  // Skip auth check on server-side to avoid SSR issues
  // Auth will be checked on client-side hydration
  if (process.server) {
    return
  }

  const { checkAuth } = useMemberAuth()
  const isAuthenticated = await checkAuth()

  if (!isAuthenticated) {
    if (to.path === '/bookings') savePtInvite(to.query.join)
    return navigateTo('/login')
  }
  if (to.path === '/') {
    const id = pendingPtInvite(true)
    if (id) return navigateTo(ptInvitePath(id))
  }
})
