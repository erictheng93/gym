export function useStoreManager() {
  const { user } = useAuth()
  const mounted = ref(false)
  if (getCurrentInstance()) onMounted(() => { mounted.value = true })
  else mounted.value = true

  const isStoreManager = computed(() => mounted.value && (user.value?.role === 'admin' || user.value?.role === 'manager'))
  return { isStoreManager }
}
