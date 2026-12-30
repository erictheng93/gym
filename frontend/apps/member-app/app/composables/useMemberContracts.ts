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
  /** paymentStatus, or SETTLED once the rest was written off; the one to show */
  displayPaymentStatus: string
  includesGroupClasses: boolean | null
  groupSize?: number
  planName: string | null
  planType: 'TIME_BASED' | 'COUNT_BASED' | null
}

/** A class pack's end date only limits refunds; its remaining lessons can still be booked. */
export function isBookableContract(contract: MemberContract, today: string, sessionDate: string) {
  return contract.status === 'ACTIVE' && contract.startDate <= today
    && (contract.planType === 'COUNT_BASED' ? (contract.availableCounts ?? 0) > 0 : contract.endDate >= sessionDate && contract.includesGroupClasses === true)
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
  SETTLED: '已結清',
  REFUNDED: '已退款'
}

interface ContractsResponse {
  success: boolean
  data: {
    contracts: MemberContract[]
    pagination: { total: number; page: number; limit: number; totalPages: number }
  }
}

const CONTRACTS_CACHE_TTL = 60_000
let contractsRequestId = 0
let inFlightContractsPromise: Promise<boolean> | null = null
let inFlightContractsMemberId: string | null = null

export const useMemberContracts = () => {
  const sessionFetch = useSessionFetch()
  const config = useRuntimeConfig()
  const apiUrl = config.public.apiBaseUrl
  const { getAuthHeader, member } = useMemberAuth()

  const contracts = useState<MemberContract[]>('member_contracts', () => [])
  const isLoading = useState('member_contracts_loading', () => false)
  const lastFetchedAt = useState<number>('member_contracts_fetched_at', () => 0)
  const lastFetchedMemberId = useState<string | null>('member_contracts_member_id', () => null)

  /** Load the member's contracts. Throws on network/API errors. */
  const fetchContracts = async (force = false) => {
    if (!member.value) return false

    const memberId = member.value.id
    if (
      !force
      && lastFetchedMemberId.value === memberId
      && lastFetchedAt.value > 0
      && Date.now() - lastFetchedAt.value < CONTRACTS_CACHE_TTL
    ) {
      return true
    }

    if (!force && inFlightContractsPromise && inFlightContractsMemberId === memberId) {
      return inFlightContractsPromise
    }

    if (force) lastFetchedAt.value = 0
    const requestId = ++contractsRequestId
    const isCurrent = () => requestId === contractsRequestId && member.value?.id === memberId
    const promise = (async () => {
      isLoading.value = true
      try {
        // The backend caps a page at 50; keep going so older contracts are not silently dropped.
        const first = await sessionFetch<ContractsResponse>(`${apiUrl}/api/member/contracts`, {
          headers: getAuthHeader(),
          query: { page: 1, limit: 50 }
        })
        if (!first.success) return false
        // Logged out / switched account while in flight: never cache another member's contracts
        if (!isCurrent()) return false

        const all: MemberContract[] = [...first.data.contracts]
        const totalPages = first.data.pagination.totalPages
        if (first.data.contracts.length > 0 && totalPages > 1) {
          const rest = await Promise.all(
            Array.from({ length: totalPages - 1 }, (_, i) =>
              sessionFetch<ContractsResponse>(`${apiUrl}/api/member/contracts`, {
                headers: getAuthHeader(),
                query: { page: i + 2, limit: 50 }
              })
            )
          )
          if (!isCurrent()) return false
          for (const res of rest) {
            if (!res.success) return false
            all.push(...res.data.contracts)
          }
        }

        contracts.value = all
        lastFetchedAt.value = Date.now()
        lastFetchedMemberId.value = memberId
        return true
      } finally {
        if (requestId === contractsRequestId) {
          isLoading.value = false
          inFlightContractsPromise = null
          inFlightContractsMemberId = null
        }
      }
    })()

    inFlightContractsPromise = promise
    inFlightContractsMemberId = memberId
    return promise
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
