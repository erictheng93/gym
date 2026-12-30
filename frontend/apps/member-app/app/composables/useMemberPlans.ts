/**
 * useMemberPlans composable
 * Plan catalogue (GET /api/member/plans) and the 「我有興趣」 action, which only
 * creates a lead for the front desk: there is no online purchase (decisions 24, 28).
 */

export interface MemberPlan {
  id: string
  name: string
  planType: 'TIME_BASED' | 'COUNT_BASED'
  description: string | null
  durationMonths: number | null
  classCounts: number | null
  daysPerCount: number
  includesGroupClasses: boolean
  price: number
}

export const planTerm = (plan: MemberPlan) => {
  if (plan.planType === 'TIME_BASED') return plan.durationMonths ? `${plan.durationMonths} 個月` : ''
  if (!plan.classCounts) return ''
  return `${plan.classCounts} 堂・${plan.classCounts * plan.daysPerCount} 天內可退費`
}

export const useMemberPlans = () => {
  const sessionFetch = useSessionFetch()
  const apiUrl = useRuntimeConfig().public.apiBaseUrl
  const { getAuthHeader } = useMemberAuth()

  const plans = useState<MemberPlan[]>('member_plans', () => [])
  const isLoading = useState('member_plans_loading', () => false)
  // Plans the member already asked about in this session (button shows 已送出)
  const interested = useState<string[]>('member_plans_interested', () => [])

  /** Throws on network/API errors. */
  const fetchPlans = async () => {
    isLoading.value = true
    try {
      const response = await sessionFetch<{ success: boolean; data: MemberPlan[] }>(`${apiUrl}/api/member/plans`, {
        headers: getAuthHeader()
      })
      plans.value = response.data
    } finally {
      isLoading.value = false
    }
  }

  /** Throws on network/API errors (e.g. 429 rate limit). */
  const sendInterest = async (planId: string) => {
    await sessionFetch(`${apiUrl}/api/member/plans/${planId}/interest`, { method: 'POST', headers: getAuthHeader() })
    if (!interested.value.includes(planId)) interested.value = [...interested.value, planId]
  }

  return { plans, isLoading, interested, fetchPlans, sendInterest }
}
