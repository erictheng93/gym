import { canOpenStaffPage, staffHome } from '~/utils/staff-navigation'

export default defineNuxtRouteMiddleware(async (to) => {
  if (to.path === '/login' || !import.meta.client) return

  const { user, checkAuth } = useAuth()
  if ((!user.value || user.value.role === 'coach') && !(await checkAuth())) return navigateTo('/login')
  if (!user.value) return navigateTo('/login')
  const { tenantInfo, groupClassesEnabled, fetchTenantInfo } = useTenant()
  if ((to.path === '/classes' || to.path.startsWith('/classes/')) && tenantInfo.value?.id !== user.value.tenantId) {
    await fetchTenantInfo()
  }
  if (!canOpenStaffPage(user.value, to.path, tenantInfo.value?.id === user.value.tenantId && groupClassesEnabled.value)) {
    if (to.path === '/') return navigateTo(staffHome(user.value))
    throw createError({ statusCode: 403, message: '無權限開啟此頁面' })
  }
})
