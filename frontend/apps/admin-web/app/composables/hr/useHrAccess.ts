export const HR_READ_ROLES: readonly string[] = ['super_admin', 'admin', 'hr', 'manager', 'vice_manager']
export const HR_ADMIN_ROLES: readonly string[] = ['super_admin', 'admin']

export const PAYROLL_ROLES: readonly string[] = [...HR_ADMIN_ROLES, 'hr']

export const PAYROLL_READ_ROLES: readonly string[] = [...PAYROLL_ROLES, 'manager']

export const useHrAccess = () => {
  const { user } = useAuth()

  // SSR has no user (auth is client-side), the client restores it before the first render:
  // the role check would flip the v-if branch and break hydration. Be optimistic until mounted
  // (the backend enforces the real gate).
  const mounted = ref(false)
  if (getCurrentInstance()) onMounted(() => { mounted.value = true })
  else mounted.value = true

  /** Can open the payroll / performance pages at all */
  const canViewHr = computed(() => !mounted.value || HR_READ_ROLES.includes(user.value?.role ?? ''))
  const canViewPayroll = computed(() => !mounted.value || PAYROLL_READ_ROLES.includes(user.value?.role ?? ''))
  /** Can run the money / approval actions (hide or disable them otherwise) */
  const canManagePayroll = computed(() => !mounted.value || PAYROLL_ROLES.includes(user.value?.role ?? ''))

  const canPay = computed(() => mounted.value && HR_ADMIN_ROLES.includes(user.value?.role ?? ''))
  const canManageTitles = computed(() => mounted.value && user.value?.role === 'admin')
  return { canViewHr, canViewPayroll, canManagePayroll, canPay, canManageTitles }
}

export default useHrAccess
