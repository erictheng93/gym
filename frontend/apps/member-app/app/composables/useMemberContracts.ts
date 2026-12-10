/**
 * useMemberContracts composable
 * Read-only list of the member's own contracts (GET /api/member/contracts).
 * Pausing/resuming a contract is a staff-only flow, so there is no mutation here.
 */

export type MemberContractStatus = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'CANCELLED' | 'TRANSFERRED'

export interface MemberContract {
  id: string
  contractNo: string
  hasSignedPdf?: boolean
  status: MemberContractStatus
  startDate: string
  endDate: string
  remainingCounts: number | null
  availableCounts: number | null
  /** plan.class_counts (COUNT_BASED); absent until backend ships §8 */
  totalCounts?: number | null
  usedCounts?: number | null
  totalAmount: number
  paidAmount: number
  paymentStatus: 'UNPAID' | 'PARTIAL' | 'PAID' | string
  includesGroupClasses: boolean | null
  planName: string | null
  planType: 'TIME_BASED' | 'COUNT_BASED' | null
}

export function isBookableContract(contract: MemberContract, today: string, sessionDate: string) {
  return contract.status === 'ACTIVE' && contract.startDate <= today && contract.endDate >= sessionDate
    && (contract.planType === 'COUNT_BASED' ? (contract.availableCounts ?? 0) > 0 : contract.includesGroupClasses === true)
}

export const CONTRACT_STATUS_LABELS: Record<string, string> = {
  DRAFT: '草稿',
  ACTIVE: '有效',
  PAUSED: '暫停中',
  EXPIRED: '已到期',
  CANCELLED: '已取消',
  TRANSFERRED: '已轉讓'
}

export const CONTRACT_PAYMENT_STATUS_LABELS: Record<string, string> = {
  UNPAID: '未付款',
  PARTIAL: '部分付款',
  PAID: '已付清',
  REFUNDED: '已退款'
}

interface ContractsResponse {
  success: boolean
  data: {
    contracts: MemberContract[]
    pagination: { total: number; page: number; limit: number; totalPages: number }
  }
}

export const useMemberContracts = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader, member } = useMemberAuth()

  const contracts = useState<MemberContract[]>('member_contracts', () => [])
  const isLoading = useState('member_contracts_loading', () => false)

  /** Load the member's contracts. Throws on network/API errors. */
  const fetchContracts = async () => {
    if (!member.value) return false

    const memberId = member.value.id
    isLoading.value = true
    try {
      // The backend caps a page at 50; keep going so older contracts are not silently dropped.
      const all: MemberContract[] = []
      for (let page = 1; ; page++) {
        const response = await sessionFetch<ContractsResponse>(`${apiUrl}/api/member/contracts`, {
          headers: getAuthHeader(),
          query: { page, limit: 50 }
        })
        if (!response.success) return false
        // Logged out / switched account while in flight: never cache another member's contracts
        if (member.value?.id !== memberId) return false
        all.push(...response.data.contracts)
        if (!response.data.contracts.length || page >= response.data.pagination.totalPages) break
      }
      contracts.value = all
      return true
    } finally {
      isLoading.value = false
    }
  }

  const downloadSignedPdf = async (contract: MemberContract) => {
    const blob = await sessionFetch<Blob>(`${apiUrl}/api/member/contracts/${contract.id}/pdf`, {
      headers: getAuthHeader(), responseType: 'blob'
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `合約-${contract.contractNo}.pdf`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
  return { contracts, isLoading, fetchContracts, downloadSignedPdf }
}
