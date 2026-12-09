import { canOpenStaffPage, staffHome } from '~/utils/staff-navigation'

export default defineNuxtRouteMiddleware(async (to) => {
  if (to.path === '/login' || !import.meta.client) return

  const { user, checkAuth } = useAuth()
  if ((!user.value || user.value.role === 'coach') && !(await checkAuth())) return navigateTo('/login')
  if (!user.value) return navigateTo('/login')
  if (!canOpenStaffPage(user.value, to.path)) {
    if (to.path === '/') return navigateTo(staffHome(user.value))
    throw createError({ statusCode: 403, message: '無權限開啟此頁面' })
  }
})
