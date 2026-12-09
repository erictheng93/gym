export function usePasswordMinimum(token?: Readonly<Ref<string>>) {
  const minimum = ref(8)
  const { getAuthHeader } = useMemberAuth()
  const apiUrl = useRuntimeConfig().public.apiBaseUrl
  onMounted(async () => {
    try {
      const response = await $fetch<{ data: { passwordMinLength: number } }>(`${apiUrl}/api/member/auth/password-policy`, {
        method: 'POST', headers: token ? {} : getAuthHeader(), body: token ? { token: token.value } : {}
      })
      minimum.value = response.data.passwordMinLength
    } catch {
      // Submission still checks the current tenant policy if this request is unavailable.
    }
  })
  return minimum
}
