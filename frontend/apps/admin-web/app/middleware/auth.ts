export default defineNuxtRouteMiddleware(async (to) => {
  if (to.path === '/login' || !import.meta.client) return

  const { user, checkAuth } = useAuth()
  if (user.value && user.value.role !== 'coach') return
  if (!(await checkAuth())) return navigateTo('/login')
})
