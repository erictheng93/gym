import { createLatestListRequest } from '~/utils/latest-list-request'
import { useFetch } from '~/composables/core/useFetch'
import type { PaymentMethod } from '~/types/schema'
import { MESSAGES } from '~/constants'
import { useErrorHandler } from '~/composables/core/useErrorHandler'
import { useApi, CACHE_KEYS } from '~/composables/core/useApi'

// =============================================================================
// Wire format of the staff contracts API (backend/src/routes/contracts.ts)
// =============================================================================

export type ContractStatus = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'CANCELLED' | 'TRANSFERRED'
export type ContractPaymentStatus = 'UNPAID' | 'PARTIAL' | 'PAID' | 'REFUNDED'
export type ContractLogType = 'PAUSE' | 'RESUME' | 'EXTEND' | 'TRANSFER' | 'CANCEL' | 'REFUND' | 'CLASS_USED' | 'CLASS_REFUND' | 'EXPIRE' | 'RENEWAL' | 'REVERT'

/** A contract row (CONTRACT_RETURNING): camelCase, decimal columns as strings ("3000.00") */
export interface ApiContract {
  id: string
  contractNo: string
  memberId: string
  planId: string
  branchId: string
  salesPersonId: string | null
  status: ContractStatus
  signDate: string | null
  reviewDeliveredOn?: string | null
  guardianName?: string | null
  guardianPhone?: string | null
  startDate: string
  originalEndDate: string
  endDate: string
  remainingCounts: number | null
  soldCounts: number | null
  totalAmount: string | number
  paidAmount: string | number
  paymentStatus: ContractPaymentStatus
  /** paymentStatus, or SETTLED once the rest was written off; the one to show */
  displayPaymentStatus: ContractPaymentStatus | 'SETTLED'
  /** files.id of the member's signature PNG (POST /contracts/:id/signature) */
  digitalSignature: string | null
  /** Set on the recipient's contract created by a transfer */
  transferredFromContractId?: string | null
  contractPdf?: string | null
  termsAccepted?: boolean
  notes: string | null
  createdAt?: string | null
  updatedAt?: string | null
}

export interface ContractMember {
  id: string
  fullName: string
  memberCode: string | null
  phone?: string | null
  email?: string | null
}

export interface ContractPlan {
  id: string
  name: string
  planType: 'TIME_BASED' | 'COUNT_BASED'
  price?: number
  durationMonths?: number | null
  classCounts?: number | null
  allowPause?: boolean
  allowTransfer?: boolean
}

/** GET /api/contracts item: the contract nested next to its joined member, plan and salesperson */
export interface ApiContractListRow {
  contract: ApiContract
  member: ContractMember | null
  plan: (Omit<ContractPlan, 'price'> & { price?: string | number }) | null
  salesPerson: { id: string; fullName: string } | null
}

export interface ApiContractLog {
  id: string
  contractId: string
  logType: ContractLogType
  startDate: string | null
  endDate: string | null
  daysAffected: number | null
  reason: string | null
  originalMemberId?: string | null
  targetMemberId?: string | null
  dateCreated: string | null
  createdByName?: string | null
}

export interface ContractCoupon { code: string; name: string; discountAmount: string }

export interface ContractTerms {
  terms: {
    name: string
    version: number
    summary: { label: string; value: string }[]
    text: string
    digest: string
  } | null
  guardianRequired: boolean | null
}

export interface SignContractBody {
  image: string
  representativeImage: string
  termsAccepted: true
  termsDigest: string
  guardian?: { name: string; phone: string; image: string }
}

/** GET /api/contracts/:id */
export interface ApiContractDetail extends ApiContractListRow {
  review?: { deliveredOn: string | null; signableOn: string; signableIfDeliveredToday?: string } | null
  branch: { id: string; name: string } | null
  /** Short-lived URL of the signature image; null when unsigned or storage is not configured */
  requireContractSignature?: boolean
  signatureUrl?: string | null
  renewalStartDate?: string | null
  coupon?: ContractCoupon | null
  logs: ApiContractLog[]
}

/** A contract as the pages use it: flat, amounts as numbers */
export interface ContractView extends Omit<ApiContract, 'totalAmount' | 'paidAmount'> {
  totalAmount: number
  paidAmount: number
  member: ContractMember | null
  plan: ContractPlan | null
  salesPerson: ApiContractListRow['salesPerson']
}

export interface ContractDetail extends ContractView {
  review: ApiContractDetail['review']
  branch: { id: string; name: string } | null
  requireContractSignature?: boolean
  signatureUrl: string | null
  renewalStartDate: string | null
  coupon: ContractCoupon | null
  logs: ApiContractLog[]
}

/** Query of GET /api/contracts; names match what the handler reads */
export interface ContractListFilters {
  page?: number
  limit?: number
  memberId?: string
  branchId?: string
  status?: ContractStatus | ''
  /** contract no., member name or member code */
  search?: string
}

/** Body of POST /api/contracts; field names match the backend zod schema exactly */
export interface CreateContractInput {
  memberId: string
  planId: string
  branchId: string
  /** YYYY-MM-DD; the backend derives endDate / remainingCounts from the plan */
  startDate: string
  totalAmount: number
  salesPersonId?: string | null
  notes?: string | null
}

/** Body of POST /api/contracts/:id/cancel */
export interface CancelContractInput {
  reason?: string
  /** Positive amount actually paid back; recorded as a COMPLETED REFUND payment in the same transaction */
  refund?: { amount: number; paymentMethod: PaymentMethod; lateReason?: string } | null
}

/** Body of POST /api/contracts/:id/transfer (manager and above) */
export interface TransferContractInput {
  toMemberId: string
  /** Optional transfer fee, recorded as a COMPLETED INCOME payment on the new contract */
  fee?: number | null
  paymentMethod?: PaymentMethod
  reason?: string
}

const toNumber = (value: unknown) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

const toNullableNumber = (value: unknown) => (value === null || value === undefined ? null : toNumber(value))

const normalizePlan = (plan: ApiContractListRow['plan']): ContractPlan | null => {
  if (!plan) return null
  return {
    ...plan,
    ...(plan.price !== undefined ? { price: toNumber(plan.price) } : {}),
    ...(plan.durationMonths !== undefined ? { durationMonths: toNullableNumber(plan.durationMonths) } : {}),
    ...(plan.classCounts !== undefined ? { classCounts: toNullableNumber(plan.classCounts) } : {})
  } as ContractPlan
}

export const normalizeContract = (
  contract: ApiContract,
  member: ContractMember | null = null,
  plan: ApiContractListRow['plan'] = null,
  salesPerson: ApiContractListRow['salesPerson'] = null
): ContractView => ({
  ...contract,
  totalAmount: toNumber(contract.totalAmount),
  paidAmount: toNumber(contract.paidAmount),
  member,
  salesPerson,
  plan: normalizePlan(plan)
})

export const normalizeContractRow = (row: ApiContractListRow): ContractView =>
  normalizeContract(row.contract, row.member, row.plan, row.salesPerson)

export const normalizeContractDetail = (detail: ApiContractDetail): ContractDetail => ({
  ...normalizeContractRow(detail),
  review: detail.review ?? null,
  branch: detail.branch ?? null,
  signatureUrl: detail.signatureUrl ?? null,
  renewalStartDate: detail.renewalStartDate ?? null,
  requireContractSignature: detail.requireContractSignature ?? true,
  coupon: detail.coupon ?? null,
  logs: detail.logs ?? []
})

import { apiErrorMessage } from '~/utils/api-error'
import { compactQuery } from '~/utils/query'
import { unconfirmedRequest } from '~/utils/unconfirmed-request'

type ListResponse = { data?: ApiContractListRow[]; pagination?: { total?: number }; meta?: { total?: number } }

const listRequests = createLatestListRequest<string>()
const inFlightSingleContractMap = new Map<string, Promise<ContractDetail | null>>()
const inFlightContractStatsMap = new Map<string, Promise<{ active: number; expired: number; draft: number }>>()
// Bumped by every successful contract write: a list read started before it must not write its result
let contractsGeneration = 0

export const useContracts = () => {
  const { apiFetch } = useFetch()
  const { handleError } = useErrorHandler()
  const { invalidateCache } = useApi()
  const contracts = useState<ContractView[]>('contracts', () => [])
  const isLoading = useState('contracts_loading', () => false)
  const totalCount = useState('contracts_total', () => 0)

  /** After a successful write: the next read sends a fresh GET and reads already in flight are discarded */
  const invalidateContractReads = () => {
    contractsGeneration++
    listRequests.clear()
    inFlightSingleContractMap.clear()
    inFlightContractStatsMap.clear()
    isLoading.value = false
  }

  const listContracts = async (filters: ContractListFilters) => {
    const response = await apiFetch<ApiContractListRow[]>('/contracts', {
      params: compactQuery({ ...filters })
    }) as unknown as ListResponse
    return {
      rows: (response.data || []).map(normalizeContractRow),
      total: toNumber(response.pagination?.total ?? response.meta?.total)
    }
  }

  const fetchContracts = async (filters: ContractListFilters = {}, force = false) => {
    const key = JSON.stringify(filters)
    isLoading.value = true
    return listRequests.run(key, force, async (isCurrent) => {
      const { page = 1, limit = 20, ...rest } = filters

      try {
        const { rows, total } = await listContracts({ page, limit, ...rest })
        if (!isCurrent()) return // stale
        contracts.value = rows
        totalCount.value = total
      } catch (error) {
        if (!isCurrent()) return
        handleError(error, {
          context: 'useContracts.fetchContracts',
          customMessage: MESSAGES.ERRORS.CONTRACT_FETCH_FAILED
        })
        contracts.value = []
        totalCount.value = 0
      } finally {
        if (isCurrent()) isLoading.value = false
      }
    })
  }

  const getContract = async (id: string, force = false): Promise<ContractDetail | null> => {
    if (!force && inFlightSingleContractMap.has(id)) {
      return inFlightSingleContractMap.get(id)!
    }

    const generation = contractsGeneration
    const promise = (async () => {
      try {
        const { data } = await apiFetch<ApiContractDetail>(`/contracts/${id}`)
        return data?.contract ? normalizeContractDetail(data) : null
      } catch (error) {
        handleError(error, {
          context: 'useContracts.getContract',
          customMessage: apiErrorMessage(error, MESSAGES.ERRORS.CONTRACT_FETCH_FAILED)
        })
        return null
      } finally {
        if (generation === contractsGeneration) inFlightSingleContractMap.delete(id)
      }
    })()

    inFlightSingleContractMap.set(id, promise)
    return promise
  }

  const invalidateAfterWrite = () => {
    invalidateCache([CACHE_KEYS.CONTRACTS, CACHE_KEYS.MEMBERS, CACHE_KEYS.PAYMENTS])
    invalidateContractReads()
  }

  /** POST to a contract action; returns the response data, or null after showing the backend's reason */
  const runAction = async <T>(
    path: string,
    body: unknown,
    context: string,
    fallback: string,
    headers?: Record<string, string>
  ): Promise<T | null> => {
    try {
      const { data } = await apiFetch<T>(path, { method: 'POST', ...(body !== undefined ? { body } : {}), ...(headers ? { headers } : {}) })
      if (!data) throw new Error(fallback)
      // 合約狀態與金額變更會影響會員狀態與付款資料
      invalidateAfterWrite()
      return data
    } catch (error) {
      handleError(error, { context, customMessage: apiErrorMessage(error, fallback) })
      return null
    }
  }

  /** Creates a DRAFT contract (activate it after payment). Returns null on failure, after showing why. */
  const createContract = async (input: CreateContractInput): Promise<ContractView | null> => {
    const body: CreateContractInput = {
      memberId: input.memberId,
      planId: input.planId,
      branchId: input.branchId,
      startDate: input.startDate,
      totalAmount: input.totalAmount,
      ...(input.salesPersonId ? { salesPersonId: input.salesPersonId } : {}),
      notes: input.notes || null
    }
    const { key, confirm } = await unconfirmedRequest('/contracts', body)
    const data = await runAction<ApiContract>('/contracts', body, 'useContracts.createContract', MESSAGES.ERRORS.CONTRACT_CREATE_FAILED, { 'Idempotency-Key': key })
    if (data) confirm()
    return data ? normalizeContract(data) : null
  }

  // 啟用草稿合約（DRAFT → ACTIVE，後端同時將會員設為 ACTIVE）
  const activateContract = (id: string) =>
    runAction<ApiContract>(`/contracts/${id}/activate`, undefined, 'useContracts.activateContract', MESSAGES.ERRORS.CONTRACT_ACTIVATE_FAILED)

  // 暫停合約：由後端驗證日期、計算天數並延長到期日（同一 transaction 寫入異動紀錄）
  const pauseContract = (id: string, pause: { startDate: string; endDate: string; reason?: string; preview?: boolean }) =>
    pause.preview
      ? apiFetch<ApiContract & { cancelledPtDates: string[] }>(`/contracts/${id}/pause`, { method: 'POST', body: pause })
          .then(({ data }) => data ?? null)
      : runAction<ApiContract & { cancelledPtDates?: string[] }>(`/contracts/${id}/pause`, pause, 'useContracts.pauseContract', MESSAGES.ERRORS.CONTRACT_PAUSE_FAILED)

  // 恢復合約（PAUSED → ACTIVE，同一 transaction 寫入異動紀錄）
  const resumeContract = (id: string) =>
    runAction<ApiContract>(`/contracts/${id}/resume`, undefined, 'useContracts.resumeContract', MESSAGES.ERRORS.CONTRACT_RESUME_FAILED)

  // 延期合約：結束日由後端順延指定天數並寫入異動紀錄
  const extendContract = (id: string, extend: { days: number; reason?: string }) =>
    runAction<ApiContract>(`/contracts/${id}/extend`, extend, 'useContracts.extendContract', MESSAGES.ERRORS.CONTRACT_EXTEND_FAILED)

  // 終止合約：狀態改為 CANCELLED、寫入異動紀錄與（選填的）退款，全部在同一 transaction
  const cancelContract = (id: string, input: CancelContractInput) =>
    runAction<{ contract: ApiContract; refund: unknown }>(
      `/contracts/${id}/cancel`,
      {
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.refund && input.refund.amount > 0 ? { refund: input.refund } : {})
      },
      'useContracts.cancelContract',
      MESSAGES.ERRORS.CONTRACT_TERMINATE_FAILED
    )

  // 轉讓合約：原合約 → TRANSFERRED，受讓人取得同到期日的新合約（店長以上，同一 transaction）
  const transferContract = async (id: string, input: TransferContractInput) => {
    const data = await runAction<{ original: ApiContract; contract: ApiContract; fee: unknown }>(
      `/contracts/${id}/transfer`,
      {
        toMemberId: input.toMemberId,
        ...(input.fee && input.fee > 0 ? { fee: input.fee, paymentMethod: input.paymentMethod } : {}),
        ...(input.reason ? { reason: input.reason } : {})
      },
      'useContracts.transferContract',
      MESSAGES.ERRORS.CONTRACT_TRANSFER_FAILED
    )
    return data ? { original: normalizeContract(data.original), contract: normalizeContract(data.contract) } : null
  }

  // 續約：以方案目前價格建立新的草稿合約（舊合約不變），回傳新合約
  const renewContract = async (id: string): Promise<ContractView | null> => {
    const data = await runAction<ApiContract>(`/contracts/${id}/renew`, undefined, 'useContracts.renewContract', MESSAGES.ERRORS.CONTRACT_RENEW_FAILED)
    return data ? normalizeContract(data) : null
  }

  const deliverContractForReview = async (id: string) => {
    const data = await runAction<ApiContract>(`/contracts/${id}/review-delivery`, undefined, 'useContracts.deliverContractForReview', '交付合約失敗')
    return data ? normalizeContract(data) : null
  }

  const getContractTerms = async (id: string): Promise<ContractTerms | null> => {
    try {
      const { data } = await apiFetch<ContractTerms>(`/contracts/${id}/terms`)
      return data ?? null
    } catch (error) {
      handleError(error, { context: 'useContracts.getContractTerms', customMessage: apiErrorMessage(error, '無法載入條款') })
      return null
    }
  }

  const signContract = async (id: string, body: SignContractBody) => {
    try {
      const { data } = await apiFetch<ApiContract>(`/contracts/${id}/signature`, { method: 'POST', body })
      if (!data) throw new Error(MESSAGES.ERRORS.CONTRACT_SIGNATURE_FAILED)
      invalidateAfterWrite()
      return { ok: true } as const
    } catch (error) {
      const status = error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : 0
      return { ok: false, status, error: status ? apiErrorMessage(error, MESSAGES.ERRORS.CONTRACT_SIGNATURE_FAILED) : '無法儲存簽名，請確認連線後重試。' } as const
    }
  }

  // 統計資料（每個狀態一次 limit=1 查詢，取 pagination.total）
  const getContractStats = async (branchId?: string, force = false) => {
    const defaultStats = { active: 0, expired: 0, draft: 0 }
    const key = branchId || '__all__'

    if (!force && inFlightContractStatsMap.has(key)) {
      return inFlightContractStatsMap.get(key)!
    }

    const generation = contractsGeneration
    const promise = (async () => {
      try {
        const [active, expired, draft] = await Promise.all(
          (['ACTIVE', 'EXPIRED', 'DRAFT'] as const).map(status => listContracts({ status, branchId, limit: 1 }))
        )
        return { active: active!.total, expired: expired!.total, draft: draft!.total }
      } catch (error) {
        handleError(error, {
          context: 'useContracts.getContractStats',
          customMessage: MESSAGES.ERRORS.CONTRACT_FETCH_FAILED,
          showToast: false
        })
        return defaultStats
      } finally {
        if (generation === contractsGeneration) inFlightContractStatsMap.delete(key)
      }
    })()

    inFlightContractStatsMap.set(key, promise)
    return promise
  }

  return {
    contracts,
    isLoading,
    totalCount,
    fetchContracts,
    getContract,
    createContract,
    activateContract,
    pauseContract,
    resumeContract,
    extendContract,
    cancelContract,
    transferContract,
    renewContract,
    deliverContractForReview,
    getContractTerms,
    signContract,
    getContractStats
  }
}
