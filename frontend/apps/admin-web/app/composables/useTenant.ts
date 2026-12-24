/**
 * useTenant - Tenant information
 *
 * Provides tenant context including:
 * - Tenant information (name, plan, status)
 */

export interface TenantInfo {
  id: string
  name: string
  slug: string
  planType: 'starter' | 'professional' | 'enterprise' | 'custom'
  status: 'trial' | 'active' | 'suspended' | 'cancelled'
  trialEndsAt: string | null
  billingCycle: 'monthly' | 'yearly'
  nextBillingDate: string | null
  groupClassesEnabled?: boolean
  settings?: Record<string, any>
}

let inFlightTenantInfoPromise: Promise<void> | null = null

export const useTenant = () => {
  const config = useRuntimeConfig()
  const apiBaseUrl = config.public.apiBaseUrl || 'http://localhost:8056'

  const tenantInfo = useState<TenantInfo | null>('tenant_info', () => null)
  const isLoading = useState('tenant_loading_info', () => false)
  const error = useState<string | null>('tenant_error', () => null)

  /**
   * Fetch tenant information from backend-v2
   */
  const fetchTenantInfo = async (force = false) => {
    if (!force && inFlightTenantInfoPromise) {
      return inFlightTenantInfoPromise
    }

    const promise = (async () => {
      isLoading.value = true
      error.value = null

      try {
        const response = await $fetch<{ success: boolean; data: TenantInfo; error?: string }>(
          `${apiBaseUrl}/api/tenant`,
          { credentials: 'include' }
        )

        if (response.success && response.data) {
          tenantInfo.value = response.data
        } else {
          error.value = response.error || '無法載入租戶資訊'
        }
      } catch (e: any) {
        console.error('[useTenant] Failed to fetch tenant info:', e)
        error.value = e.message || '無法載入租戶資訊'
      }
    })().finally(() => {
      if (inFlightTenantInfoPromise === promise) {
        inFlightTenantInfoPromise = null
        isLoading.value = false
      }
    })

    inFlightTenantInfoPromise = promise
    return promise
  }

  /**
   * Check if tenant is active (not suspended or cancelled)
   */
  const isTenantActive = computed(() => {
    if (!tenantInfo.value) return false
    return tenantInfo.value.status === 'active' || tenantInfo.value.status === 'trial'
  })

  /**
   * Check if trial has expired
   */
  const isTrialExpired = computed(() => {
    if (!tenantInfo.value?.trialEndsAt) return false
    return new Date(tenantInfo.value.trialEndsAt) < new Date()
  })

  /**
   * Get tenant status text in Chinese
   */
  const tenantStatusText = computed(() => {
    if (!tenantInfo.value) return ''
    switch (tenantInfo.value.status) {
      case 'trial': return '試用中'
      case 'active': return '正常'
      case 'suspended': return '已暫停'
      case 'cancelled': return '已取消'
      default: return '未知'
    }
  })

  /**
   * Get plan type text in Chinese
   */
  const planTypeText = computed(() => {
    if (!tenantInfo.value) return ''
    switch (tenantInfo.value.planType) {
      case 'starter': return '入門版'
      case 'professional': return '專業版'
      case 'enterprise': return '企業版'
      case 'custom': return '自訂版'
      default: return '未知'
    }
  })

  return {
    // State
    tenantInfo,
    groupClassesEnabled: computed(() => (tenantInfo.value?.settings?.system?.bookingSettings?.groupClassesEnabled ?? tenantInfo.value?.groupClassesEnabled) === true),
    isLoading,
    error,
    // Actions
    fetchTenantInfo,
    // Computed
    isTenantActive,
    isTrialExpired,
    tenantStatusText,
    planTypeText,
  }
}
