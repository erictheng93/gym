<script lang="ts">
import { STATUS, LABELS } from '~/constants'

const contractDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
})


const CONTRACT_STATUS_BADGE_MAP: Record<string, { label: string; class: string }> = {
  DRAFT: { label: STATUS.CONTRACT.DRAFT, class: '' },
  ACTIVE: { label: STATUS.CONTRACT.ACTIVE, class: 'badge-success' },
  PAUSED: { label: STATUS.CONTRACT.PAUSED, class: 'badge-warning' },
  EXPIRED: { label: STATUS.CONTRACT.EXPIRED, class: 'badge-error' },
  CANCELLED: { label: STATUS.CONTRACT.CANCELLED, class: 'badge-error' },
  TRANSFERRED: { label: STATUS.CONTRACT.TRANSFERRED, class: '' }
}

const PAYMENT_STATUS_BADGE_MAP: Record<string, { label: string; class: string }> = {
  UNPAID: { label: STATUS.PAYMENT.UNPAID, class: 'badge-error' },
  PARTIAL: { label: STATUS.PAYMENT.PARTIAL, class: 'badge-warning' },
  PAID: { label: STATUS.PAYMENT.PAID, class: 'badge-success' },
  SETTLED: { label: STATUS.PAYMENT.SETTLED, class: 'badge-success' },
  REFUNDED: { label: STATUS.PAYMENT.REFUNDED, class: '' }
}

/** A payment row's status → label + design-system status color */
const PAYMENT_RECORD_BADGE_MAP: Record<string, { label: string; class: string }> = {
  PENDING: { label: STATUS.PAYMENT_RECORD.PENDING, class: 'badge-warning' },
  COMPLETED: { label: STATUS.PAYMENT_RECORD.COMPLETED, class: 'badge-success' },
  VOIDED: { label: STATUS.PAYMENT_RECORD.VOIDED, class: '' },
  FAILED: { label: STATUS.PAYMENT_RECORD.FAILED, class: 'badge-error' }
}

const PAYMENT_METHOD_LABEL_MAP: Record<string, string> = LABELS.PAYMENT_METHOD

const LOG_TYPE_LABEL_MAP: Record<string, string> = {
  EXPIRE: '到期',
  CLASS_REFUND: '退回堂數',
  PAUSE: LABELS.LOG_TYPE.PAUSE,
  RESUME: LABELS.LOG_TYPE.RESUME,
  EXTEND: LABELS.LOG_TYPE.EXTENSION,
  EXTENSION: LABELS.LOG_TYPE.EXTENSION,
  TRANSFER: LABELS.LOG_TYPE.TRANSFER,
  CANCEL: LABELS.LOG_TYPE.CANCEL,
  REFUND: LABELS.LOG_TYPE.REFUND,
  RENEWAL: LABELS.LOG_TYPE.RENEWAL,
  REVERT: LABELS.LOG_TYPE.REVERT,
  CLASS_USED: LABELS.LOG_TYPE.CLASS_USED
}
</script>

<script setup lang="ts">
import { useStoreManager } from '~/composables/useStoreManager'
import { toLocalDateString, formatCurrency } from '@gym-nexus/shared/utils'
import type { PaymentMethod } from '~/types/schema'
import type { ContractDetail } from '~/composables/useContracts'
import type { ApiMember } from '~/composables/useMembers'
import type { PaymentSummary } from '~/composables/usePayments'
import { pastRefundDeadline } from '~/utils/refund-deadline'
import { MESSAGES, PAGES } from '~/constants'
import { validateUUIDParam } from '~/utils/validation'
import { totalOutstanding, useReceivables, type ReceivableState } from '~/composables/useReceivables'
import type { CouponValidation } from '~/composables/useCoupons'

const { isStoreManager } = useStoreManager()

definePageMeta({
  middleware: 'auth',
  validate: validateUUIDParam('contractId')
})

const route = useRoute()
const router = useRouter()
const {
  getContract,
  activateContract,
  pauseContract,
  resumeContract,
  extendContract,
  cancelContract,
  transferContract,
  renewContract,
  deliverContractForReview
} = useContracts()
const { confirm } = useConfirm()
const { user } = useAuth()
const { searchMembers } = useMembers()
const { fetchPayments, payments, getPaymentStats } = usePayments()
const { validateCoupon, redeemCoupon } = useCoupons()
const { ofContract } = useReceivables()

const contract = ref<ContractDetail | null>(null)
const isLoading = ref(true)

const showPauseModal = ref(false)
const showResumeModal = ref(false)
const showTerminateModal = ref(false)
const showExtendModal = ref(false)
const showTransferModal = ref(false)
const showSignModal = ref(false)
const showCouponModal = ref(false)
const isProcessing = ref(false)

const pauseForm = reactive({
  startDate: toLocalDateString(),
  endDate: '',
  reason: ''
})

const terminateForm = reactive({
  reason: '',
  refundAmount: 0,
  refundMethod: 'CASH' as PaymentMethod,
  lateReason: ''
})

const extendForm = reactive({
  days: 0,
  reason: ''
})

const transferForm = reactive({
  search: '',
  member: null as ApiMember | null,
  fee: 0,
  feeMethod: 'CASH' as PaymentMethod,
  reason: ''
})
const transferResults = ref<ApiMember[]>([])
const hasSearchedRecipient = ref(false)

const contractApiBase = useRuntimeConfig().public.apiBaseUrl

const contractId = computed(() => route.params.contractId as string)

let loadSeq = 0
// Also the refresh after a write: the contract on screen stays until a newer one arrives
const loadContract = async () => {
  const seq = ++loadSeq
  isLoading.value = true
  try {
    // getContract / fetchPayments show their own error toasts
    const [contractData, , stats, instalments] = await Promise.all([
      getContract(contractId.value, true),
      fetchPayments({ contractId: contractId.value }, true),
      // totals over the full history; the list above is only its first page
      getPaymentStats(undefined, undefined, undefined, contractId.value),
      ofContract(contractId.value).catch(() => {
        useToast().error('分期資料載入失敗，請重新整理')
        return null
      })
    ])
    if (seq !== loadSeq || !contractData) return
    contract.value = contractData
    paymentStats.value = stats
    if (instalments) receivables.value = instalments
  } finally {
    if (seq === loadSeq) isLoading.value = false
  }
}

onMounted(loadContract)

const formatDate = (dateStr: string | null | undefined) => {
  if (!dateStr) return '—'
  return contractDateFormatter.format(new Date(dateStr))
}


const DAY_MS = 86_400_000
const daysLeft = computed(() => {
  const end = contract.value?.endDate
  return end ? Math.max(0, Math.ceil((new Date(end).getTime() - Date.now()) / DAY_MS)) : 0
})
const periodPct = computed(() => {
  const c = contract.value
  if (!c?.startDate || !c.endDate) return 0
  const start = new Date(c.startDate).getTime()
  const total = new Date(c.endDate).getTime() - start
  return total > 0 ? Math.min(100, Math.max(0, Math.round(((Date.now() - start) / total) * 100))) : 0
})
// 已收 = 已完成的收款 - 已完成的退款
const paymentStats = ref<PaymentSummary | null>(null)
// getPaymentStats returns all zeros on failure; then fall back to the server-kept paidAmount
// (COMPLETED income, refunds not subtracted) instead of showing a paid contract as unpaid
const fullyRefunded = computed(() => contract.value?.paymentStatus === 'REFUNDED')
const paidTotal = computed(() => fullyRefunded.value ? 0 : paymentStats.value?.paymentCount
  ? paymentStats.value.netIncome
  : Number(contract.value?.paidAmount || 0))
const receivables = ref<ReceivableState[]>([])
// The server's balance: a refund does not raise it and a write-off lowers it. Drafts, ended and settled contracts have none.
const owedTotal = computed(() => receivables.value.length ? totalOutstanding(receivables.value) : fullyRefunded.value ? 0 : Math.max(0, Number(contract.value?.totalAmount || 0) - paidTotal.value))
const payPct = computed(() => {
  const total = Number(contract.value?.totalAmount || 0)
  return total > 0 ? Math.min(100, Math.max(0, Math.round((paidTotal.value / total) * 100))) : 0
})

const getStatusBadge = (status: string) => {
  return CONTRACT_STATUS_BADGE_MAP[status] || { label: status, class: '' }
}

const getPaymentRecordBadge = (status: string) => {
  return PAYMENT_RECORD_BADGE_MAP[status] || { label: status, class: '' }
}

const getPaymentMethodLabel = (method: string | null) => (method ? PAYMENT_METHOD_LABEL_MAP[method] || method : '—')

const getPaymentStatusBadge = (status: string) => {
  return PAYMENT_STATUS_BADGE_MAP[status] || { label: status, class: '' }
}

const getPlanTypeLabel = (type: string) => {
  return type === 'TIME_BASED' ? LABELS.CONTRACT_TYPE.TIME_BASED : LABELS.CONTRACT_TYPE.COUNT_BASED
}

const getLogTypeLabel = (type: string) => {
  return LOG_TYPE_LABEL_MAP[type] || type
}

/** Runs one contract action; on failure the composable has already shown the backend's reason */
const runAction = async (action: () => Promise<unknown>, successMessage: string, onSuccess?: () => void) => {
  if (isProcessing.value) return
  isProcessing.value = true
  try {
    const result = await action()
    if (result) {
      showWritten(result)
      onSuccess?.()
      useToast().success(successMessage)
      void loadContract()
    }
  } finally {
    isProcessing.value = false
  }
}

/** Shows the new state at once when the response is a contract row; the refresh brings the rest */
const showWritten = (result: unknown) => {
  const row = ((result as { contract?: unknown }).contract ?? result) as Partial<ContractDetail>
  if (!contract.value || !row.status) return
  const { status, startDate, endDate } = row
  contract.value = { ...contract.value, status, ...(startDate && { startDate }), ...(endDate && { endDate }) }
}

/** Which header or card button is waiting, so only that one changes its label */
const running = ref<'' | 'activate' | 'renew' | 'deliver' | 'coupon'>('')

// 暫停合約（日期驗證、天數計算與延長到期日都由後端處理）
const isPauseRangeValid = computed(() =>
  !!pauseForm.startDate && pauseForm.startDate <= toLocalDateString() && pauseForm.endDate > pauseForm.startDate
)

const pausePreviewDates = ref<string[]>([])
const pausePreviewLoading = ref(false)
const pausePreviewError = ref('')
let pausePreviewSeq = 0

watch([showPauseModal, () => pauseForm.startDate, () => pauseForm.endDate], async ([open, startDate, endDate]) => {
  const seq = ++pausePreviewSeq
  pausePreviewDates.value = []
  pausePreviewError.value = ''
  if (!open || !contract.value || !isPauseRangeValid.value) {
    pausePreviewLoading.value = false
    return
  }
  pausePreviewLoading.value = true
  try {
    const res = await pauseContract(contract.value.id, { startDate, endDate, preview: true })
    if (seq === pausePreviewSeq) pausePreviewDates.value = res?.cancelledPtDates ?? []
  } catch (e) {
    if (seq === pausePreviewSeq) {
      pausePreviewError.value = (e as { data?: { error?: string } }).data?.error
        || (e instanceof Error ? e.message : '無法查詢暫停期間的教練課')
    }
  } finally {
    if (seq === pausePreviewSeq) pausePreviewLoading.value = false
  }
})

const handlePause = async () => {
  if (!contract.value || !isPauseRangeValid.value || pausePreviewLoading.value || pausePreviewError.value) return
  const id = contract.value.id
  await runAction(
    () => pauseContract(id, {
      startDate: pauseForm.startDate,
      endDate: pauseForm.endDate,
      reason: pauseForm.reason || undefined
    }),
    MESSAGES.SUCCESS.CONTRACT_PAUSED,
    () => { showPauseModal.value = false }
  )
}

// 恢復合約（POST /contracts/:id/resume，後端同一 transaction 寫入異動紀錄）
const handleResume = async () => {
  if (!contract.value) return
  const id = contract.value.id
  await runAction(() => resumeContract(id), MESSAGES.SUCCESS.CONTRACT_RESUMED, () => {
    showResumeModal.value = false
  })
}

// 啟用草稿合約（金流只付部分金額時不會自動啟用，由櫃台確認後手動啟用；須先完成會員簽名）
const handleActivate = async () => {
  if (!contract.value || !activationReady.value) return

  const confirmed = await confirm({
    title: PAGES.CONTRACTS.ACTIVATE_CONTRACT,
    message: '請確認款項已收妥。啟用後會員即可報到使用。',
    confirmText: PAGES.CONTRACTS.ACTIVATE_CONTRACT,
    type: 'info',
    confirmVariant: 'primary'
  })
  if (!confirmed) return

  const id = contract.value.id
  running.value = 'activate'
  await runAction(() => activateContract(id), MESSAGES.SUCCESS.CONTRACT_ACTIVATED)
  running.value = ''
}

const status = computed(() => contract.value?.status)

// 檢查是否可以啟用（後端要求已簽名）
const canActivate = computed(() => status.value === 'DRAFT')
const isSigned = computed(() => !!contract.value?.contractPdf)
const activationReady = computed(() => isSigned.value || contract.value?.requireContractSignature === false)
const review = computed(() => contract.value?.review)
const reviewing = computed(() => !!review.value && toLocalDateString() < review.value.signableOn)

// 與後端一致：轉讓限店長以上
const isManager = computed(() => ['super_admin', 'admin', 'manager'].includes(user.value?.role ?? ''))

// 檢查是否可以暫停
const canPause = computed(() => status.value === 'ACTIVE' && !!contract.value?.plan?.allowPause)

// 檢查是否可以恢復
const canResume = computed(() => status.value === 'PAUSED')

// 轉讓：限有效合約、方案允許轉讓、店長以上（docs/product-decisions.md #2）
const canTransfer = computed(() =>
  status.value === 'ACTIVE' && !!contract.value?.plan?.allowTransfer && isManager.value
)

// 後端會拒絕未付清的合約：受讓人的新合約金額為 0，餘款轉讓後無法再收
const isFullyPaid = computed(() => (contract.value?.paidAmount ?? 0) >= (contract.value?.totalAmount ?? 0))

// 優惠券：限未簽名、未收款且尚未用過券的草稿（docs/product-decisions.md #105）
const canUseCoupon = computed(() => status.value === 'DRAFT' && !contract.value?.coupon
  && !contract.value?.digitalSignature && !isSigned.value && !contract.value?.paidAmount)

const couponCode = ref('')
const couponCheck = ref<CouponValidation | null>(null)

const openCouponModal = () => {
  couponCode.value = ''
  couponCheck.value = null
  showCouponModal.value = true
}

const checkCoupon = async () => {
  const code = couponCode.value.trim()
  if (!contract.value || !code || isProcessing.value) return
  isProcessing.value = true
  running.value = 'coupon'
  try {
    const result = await validateCoupon(code, contract.value.totalAmount, contract.value.memberId)
    if (code === couponCode.value.trim()) couponCheck.value = result
  } finally {
    isProcessing.value = false
    running.value = ''
  }
}

const handleRedeemCoupon = async () => {
  const coupon = couponCheck.value?.coupon
  if (!contract.value || !coupon) return
  const { id, memberId } = contract.value
  await runAction(() => redeemCoupon(coupon.id, { memberId, contractId: id }), MESSAGES.SUCCESS.COUPON_APPLIED, () => {
    showCouponModal.value = false
  })
}

// 檢查是否可以終止（POST /contracts/:id/cancel 接受 DRAFT / ACTIVE / PAUSED）
const canTerminate = computed(() => status.value === 'DRAFT' || status.value === 'ACTIVE' || status.value === 'PAUSED')

// 檢查是否可以延期
const isPastRefundDeadline = (date?: string) => !!contract.value
  && pastRefundDeadline({ endDate: contract.value.endDate, planType: contract.value.plan?.planType }, date)
const canExtend = computed(() => (status.value === 'ACTIVE' || status.value === 'PAUSED') && !isPastRefundDeadline())

// 續約：有效或已到期的合約（docs/product-decisions.md #3）
const canRenew = computed(() => status.value === 'ACTIVE' || status.value === 'EXPIRED')

// 預覽延期後的結束日（實際日期以後端計算為準；用 UTC 避免時區位移）
const extendedEndDate = computed(() => {
  if (!contract.value?.endDate || !extendForm.days || extendForm.days <= 0) return ''
  const end = new Date(`${contract.value.endDate}T00:00:00Z`)
  end.setUTCDate(end.getUTCDate() + extendForm.days)
  return end.toISOString().slice(0, 10)
})

const isExtendValid = computed(() => Number.isInteger(extendForm.days) && extendForm.days > 0)

// 終止合約：狀態、異動紀錄與退款由後端在同一個 transaction 完成，任何一步失敗都不會留下部分結果。
// 可退金額上限以後端計算為準（已收 − 已退）；前端先擋超過已收金額的輸入。
const isRefundValid = computed(() =>
  terminateForm.refundAmount >= 0 && terminateForm.refundAmount <= (contract.value?.paidAmount ?? 0)
)

const refundIsLate = computed(() => isStoreManager.value && terminateForm.refundAmount > 0 && isPastRefundDeadline())
const canTerminateNow = computed(() => isRefundValid.value && (!refundIsLate.value || !!terminateForm.lateReason.trim()))

const handleTerminate = async () => {
  if (!contract.value || !canTerminateNow.value) return
  const id = contract.value.id
  await runAction(
    () => cancelContract(id, {
      reason: terminateForm.reason.trim() || undefined,
      refund: isStoreManager.value && terminateForm.refundAmount > 0
        ? {
            amount: terminateForm.refundAmount, paymentMethod: terminateForm.refundMethod,
            ...(refundIsLate.value ? { lateReason: terminateForm.lateReason.trim() } : {})
          }
        : null
    }),
    MESSAGES.SUCCESS.CONTRACT_TERMINATED,
    () => {
      showTerminateModal.value = false
      terminateForm.reason = ''
      terminateForm.refundAmount = 0
      terminateForm.refundMethod = 'CASH'
      terminateForm.lateReason = ''
    }
  )
}

// 延期合約（POST /contracts/:id/extend）
const handleExtend = async () => {
  if (!contract.value || !isExtendValid.value) return
  const id = contract.value.id
  await runAction(
    () => extendContract(id, { days: extendForm.days, reason: extendForm.reason.trim() || undefined }),
    MESSAGES.SUCCESS.CONTRACT_EXTENDED,
    () => {
      showExtendModal.value = false
      extendForm.days = 0
      extendForm.reason = ''
    }
  )
}

// 轉讓：搜尋受讓會員（排除原會員），選填手續費
const searchRecipients = async () => {
  const query = transferForm.search.trim()
  if (!query) return
  const rows = await searchMembers(query, 8)
  transferResults.value = rows.filter(m => m.id !== contract.value?.memberId)
  hasSearchedRecipient.value = true
}

const isTransferFeeValid = computed(() => transferForm.fee >= 0)

const openTransferModal = () => {
  transferForm.search = ''
  transferForm.member = null
  transferForm.fee = 0
  transferForm.feeMethod = 'CASH'
  transferForm.reason = ''
  transferResults.value = []
  hasSearchedRecipient.value = false
  showTransferModal.value = true
}

const handleTransfer = async () => {
  if (!contract.value || !transferForm.member || !isTransferFeeValid.value || isProcessing.value) return
  const id = contract.value.id
  isProcessing.value = true
  try {
    const result = await transferContract(id, {
      toMemberId: transferForm.member.id,
      ...(transferForm.fee > 0 ? { fee: transferForm.fee, paymentMethod: transferForm.feeMethod } : {}),
      reason: transferForm.reason.trim() || undefined
    })
    if (result) {
      showTransferModal.value = false
      useToast().success(MESSAGES.SUCCESS.CONTRACT_TRANSFERRED)
      router.push(`/contracts/${result.contract.id}`)
    }
  } finally {
    isProcessing.value = false
  }
}

const handleRenew = async () => {
  if (!contract.value) return
  const startLabel = contract.value.renewalStartDate ? formatDate(contract.value.renewalStartDate) : '-'
  const confirmed = await confirm({
    title: PAGES.CONTRACTS.RENEW_CONTRACT,
    message: `${PAGES.CONTRACTS.RENEW_CONFIRM_MESSAGE}${PAGES.CONTRACTS.RENEW_START_DATE}：${startLabel}，${PAGES.CONTRACTS.RENEW_AMOUNT}：${formatCurrency(contract.value.plan?.price ?? 0)}`,
    confirmText: PAGES.CONTRACTS.CONFIRM_RENEW,
    type: 'info',
    confirmVariant: 'primary'
  })
  if (!confirmed) return

  if (isProcessing.value) return
  const id = contract.value.id
  isProcessing.value = true
  running.value = 'renew'
  try {
    const renewed = await renewContract(id)
    if (renewed) {
      useToast().success(MESSAGES.SUCCESS.CONTRACT_RENEWED)
      // 前往新草稿：套用優惠券、簽名後啟用
      router.push(`/contracts/${renewed.id}`)
    }
  } finally {
    isProcessing.value = false
    running.value = ''
  }
}

const deliver = async () => {
  const current = contract.value
  if (!current?.review || isProcessing.value) return
  const { deliveredOn, signableOn, signableIfDeliveredToday } = current.review
  const first = signableIfDeliveredToday ?? signableOn
  const shift = current.status === 'DRAFT' && current.startDate < first
  const message = (deliveredOn ? '審閱期會重新計算。請重新下載合約並交給會員。' : '')
    + '最早 ' + first + ' 可簽名。' + (shift ? '起始日會改為 ' + first + '，到期日順延相同天數。' : '')
  if (!await confirm({ title: deliveredOn ? '重新交付合約？' : '交付合約供審閱？', message, confirmText: '確認交付' })) return
  running.value = 'deliver'
  await runAction(() => deliverContractForReview(current.id), '已記錄交付日，請下載審閱用合約交給會員。')
  running.value = ''
}

const signed = () => {
  showSignModal.value = false
  useToast().success(MESSAGES.SUCCESS.CONTRACT_SIGNED)
  void loadContract()
}

// 打開延期 Modal
const openExtendModal = () => {
  extendForm.days = 0
  extendForm.reason = ''
  showExtendModal.value = true
}

// 打開終止 Modal
const openTerminateModal = () => {
  terminateForm.reason = ''
  terminateForm.refundAmount = 0
  terminateForm.refundMethod = 'CASH'
  showTerminateModal.value = true
}
</script>

<template>
  <div class="page contract-detail-page">
    <!-- Loading State -->
    <div v-if="isLoading && !contract" class="loading-container">
      <div class="loading-spinner-large" />
      <p class="text-secondary mt-md">{{ MESSAGES.ACTIONS.LOADING }}</p>
    </div>

    <template v-else-if="contract">
      <!-- Header -->
      <header class="page-header">
        <div>
          <button class="back-btn" @click="router.back()">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m15 18-6-6 6-6" />
            </svg>
            {{ MESSAGES.ACTIONS.BACK }}
          </button>
        </div>
        <div class="acts header-actions">
          <button
            v-if="canActivate"
            class="btn btn-primary"
            :disabled="isProcessing || !activationReady"
            :title="activationReady ? undefined : PAGES.CONTRACTS.SIGN_REQUIRED_TO_ACTIVATE"
            @click="handleActivate"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" />
            </svg>
            {{ running === 'activate' ? MESSAGES.ACTIONS.PROCESSING : PAGES.CONTRACTS.ACTIVATE_CONTRACT }}
          </button>
          <button v-if="canUseCoupon" class="btn btn-secondary" :disabled="isProcessing" @click="openCouponModal">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" /><path d="M13 5v2" /><path d="M13 17v2" /><path d="M13 11v2" />
            </svg>
            {{ PAGES.CONTRACTS.APPLY_COUPON }}
          </button>
          <button v-if="canPause" class="btn btn-secondary" @click="showPauseModal = true">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="14" y="4" width="4" height="16" rx="1" /><rect x="6" y="4" width="4" height="16" rx="1" />
            </svg>
            {{ PAGES.CONTRACTS.PAUSE_CONTRACT }}
          </button>
          <button v-if="canResume" class="btn btn-primary" @click="showResumeModal = true">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="6 3 20 12 6 21 6 3" />
            </svg>
            {{ PAGES.CONTRACTS.RESUME_CONTRACT }}
          </button>
          <button v-if="canExtend" class="btn btn-tinted-gray" @click="openExtendModal">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M8 2v4" /><path d="M16 2v4" /><rect width="18" height="18" x="3" y="4" rx="2" /><path d="M3 10h18" /><path d="M16 16h2" /><path d="M16 12h2" />
            </svg>
            {{ PAGES.CONTRACTS.EXTEND_CONTRACT }}
          </button>
          <button
            v-if="canTransfer"
            class="btn btn-tinted-gray"
            :disabled="isProcessing || !isFullyPaid"
            :title="isFullyPaid ? undefined : PAGES.CONTRACTS.PAY_BEFORE_TRANSFER"
            @click="openTransferModal"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M16 3h5v5" /><path d="M8 3H3v5" /><path d="M21 3l-7 7" /><path d="M3 21l7-7" /><path d="M16 21h5v-5" /><path d="M8 21H3v-5" />
            </svg>
            {{ PAGES.CONTRACTS.TRANSFER_CONTRACT }}
          </button>
          <button v-if="canRenew" class="btn btn-tinted-gray" :disabled="isProcessing" @click="handleRenew">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" />
            </svg>
            {{ running === 'renew' ? MESSAGES.ACTIONS.PROCESSING : PAGES.CONTRACTS.RENEW_CONTRACT }}
          </button>
          <button v-if="canTerminate" class="btn btn-danger-soft" @click="openTerminateModal">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10" /><path d="m15 9-6 6" /><path d="m9 9 6 6" />
            </svg>
            {{ PAGES.CONTRACTS.TERMINATE_CONTRACT }}
          </button>
        </div>
      </header>

      <!-- Contract Hero (the page's one ink card) -->
      <section class="card card--ink hero-c rise">
        <div>
          <div class="hero-c__top">
            <code class="code-ink">{{ contract.contractNo }}</code>
            <span :class="['badge badge--dot', getStatusBadge(contract.status).class]">
              {{ getStatusBadge(contract.status).label }}
            </span>
          </div>
          <h1 class="hero-title">{{ contract.plan?.name || '—' }}</h1>
          <p class="hero-who">
            <span>{{ contract.member?.fullName }}</span>
            <NuxtLink v-if="contract.member?.id" :to="`/members/${contract.member.id}`">{{ PAGES.CONTRACTS.VIEW_MEMBER }}</NuxtLink>
          </p>
          <div class="period">
            <div class="period__row">
              <span class="display-number">{{ daysLeft }}<small>天</small></span>
              <span class="caption">{{ contract.plan?.planType === 'COUNT_BASED' ? `${PAGES.CONTRACTS.REFUNDABLE_UNTIL} ${formatDate(contract.endDate)}` : PAGES.CONTRACTS.END_DATE }}</span>
            </div>
            <div class="bar" role="progressbar" :aria-valuenow="periodPct" aria-valuemin="0" aria-valuemax="100"><span :style="{ width: `${periodPct}%` }" /></div>
            <div class="dates"><span>{{ formatDate(contract.startDate) }}</span><span>{{ formatDate(contract.endDate) }}</span></div>
          </div>
        </div>
        <div class="hero-c__r">
          <span class="caption">{{ PAGES.CONTRACTS.CONTRACT_AMOUNT }}</span>
          <span class="display-number">{{ formatCurrency(contract.totalAmount) }}</span>
          <div class="bar bar--pay" role="progressbar" :aria-valuenow="payPct" aria-valuemin="0" aria-valuemax="100"><span :style="{ width: `${payPct}%` }" /></div>
          <div class="hero-c__pay"><span>已收 <b>{{ formatCurrency(paidTotal) }}</b></span><span>尚欠 <b>{{ formatCurrency(owedTotal) }}</b></span></div>
          <span :class="['badge badge--dot self-start', getPaymentStatusBadge(contract.displayPaymentStatus).class]">
            {{ getPaymentStatusBadge(contract.displayPaymentStatus).label }}
          </span>
        </div>
      </section>

      <div class="bento detail-bento">
        <!-- Payments -->
        <section class="card card-pad span-7 payments-section">
          <div class="pay-head">
            <h2 class="section-title">{{ PAGES.CONTRACTS.PAYMENT_RECORDS }}</h2>
            <!-- the payment form loads contracts per member, so it needs both ids -->
            <NuxtLink
              :to="{ path: '/payments/new', query: { contract: contractId, member: contract.member?.id } }"
              class="btn btn-primary btn-small"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M5 12h14" /><path d="M12 5v14" />
              </svg>
              {{ PAGES.CONTRACTS.ADD_PAYMENT }}
            </NuxtLink>
          </div>

          <p v-if="payments.length === 0" class="empty-payments text-secondary">{{ PAGES.CONTRACTS.NO_PAYMENTS }}</p>

          <div v-else class="payments-list">
            <div
              v-for="payment in payments"
              :key="payment.id"
              class="payment-item"
              :class="{ 'payment-not-received': payment.status !== 'COMPLETED' }"
            >
              <div class="payment-type" :class="payment.type === 'INCOME' ? 'payment-income' : 'payment-refund'">
                {{ payment.type === 'INCOME' ? LABELS.PAYMENT_TYPE.INCOME : LABELS.PAYMENT_TYPE.REFUND }}
              </div>
              <div class="payment-info">
                <span class="payment-amount">{{ formatCurrency(payment.amount) }}</span>
                <span class="payment-method text-secondary">{{ getPaymentMethodLabel(payment.paymentMethod) }} · {{ formatDate(payment.paymentDate) }}</span>
              </div>
              <span :class="['badge badge--dot', getPaymentRecordBadge(payment.status).class]" data-testid="payment-record-status">
                {{ getPaymentRecordBadge(payment.status).label }}
              </span>
            </div>
          </div>
        </section>

        <!-- Signature + change log -->
        <div class="span-5 side-stack">
          <ContractInstalments
            v-if="receivables.length"
            :contract-id="contract.id" :status="contract.status" :paid-amount="contract.paidAmount"
            :states="receivables" :can-manage="isStoreManager" @changed="loadContract"
          />
          <section v-if="contract.digitalSignature || isSigned || review" class="card card-pad signature-card" data-testid="signature-card">
            <h3 class="card-title">{{ PAGES.CONTRACTS.E_SIGNATURE }}</h3>
            <div v-if="contract.signatureUrl" class="signature-preview">
              <img :src="contract.signatureUrl" :alt="PAGES.CONTRACTS.E_SIGNATURE" />
            </div>
            <p v-else-if="isSigned" class="signature-status text-success">{{ PAGES.CONTRACTS.SIGNED }}</p>
            <p v-else class="signature-status text-secondary">
              {{ PAGES.CONTRACTS.NOT_SIGNED }}<template v-if="canActivate && !activationReady">：{{ PAGES.CONTRACTS.SIGN_REQUIRED_TO_ACTIVATE }}</template>
            </p>
            <p v-if="contract.guardianName">法定代理人 {{ contract.guardianName }} · {{ contract.guardianPhone }}</p>
            <template v-if="!isSigned && review">
              <p v-if="review.deliveredOn" class="review-date">
                已於 {{ review.deliveredOn }} 交付，最早 {{ review.signableOn }} 可簽名
              </p>
              <p v-else class="review-date">尚未交付</p>
              <button class="btn btn-secondary btn-small" data-testid="deliver" :disabled="isProcessing" @click="deliver">
                {{ running === 'deliver' ? MESSAGES.ACTIONS.PROCESSING : review.deliveredOn ? '重新交付' : '交付合約供審閱' }}
              </button>
            </template>
            <a v-if="isSigned || review?.deliveredOn" class="btn btn-secondary btn-small" :href="`${contractApiBase}/api/pdf/contracts/${contract.id}/pdf`">
              {{ isSigned ? '下載簽署版 PDF' : '下載審閱用合約' }}
            </a>
            <button
              v-if="review && (isSigned || review.deliveredOn)" class="btn btn-primary btn-small signature-action"
              :disabled="reviewing || isProcessing" @click="showSignModal = true"
            >
              {{ isSigned ? PAGES.CONTRACTS.RESIGN_CONTRACT : PAGES.CONTRACTS.SIGN_CONTRACT }}
            </button>
          </section>

          <section v-if="contract.logs && contract.logs.length > 0" class="card card-pad logs-section">
            <h3 class="card-title">{{ PAGES.CONTRACTS.CHANGE_LOG }}</h3>
            <ul class="logs-timeline">
              <li v-for="log in contract.logs" :key="log.id" class="log-item">
                <div class="log-type-badge" :class="`log-${log.logType.toLowerCase()}`">
                  {{ getLogTypeLabel(log.logType) }}
                </div>
                <div class="log-content">
                  <div class="log-dates">
                    <span>{{ formatDate(log.startDate) }}</span>
                    <span v-if="log.endDate && log.endDate !== log.startDate"> → {{ formatDate(log.endDate) }}</span>
                  </div>
                  <p v-if="log.daysAffected" class="log-days">{{ PAGES.CONTRACTS.DAYS_AFFECTED }}：{{ log.daysAffected }} {{ PAGES.CONTRACTS.DAYS_UNIT }}</p>
                  <p v-if="log.reason" class="log-reason text-secondary">{{ log.reason }}</p>
                  <div v-if="log.createdByName" class="log-meta">
                    <span class="log-operator">{{ log.createdByName }}</span>
                    <span class="text-caption text-secondary">{{ formatDate(log.dateCreated) }}</span>
                  </div>
                </div>
              </li>
            </ul>
          </section>
        </div>

        <!-- Member Info -->
        <section class="card card-pad span-4">
          <h3 class="card-title">{{ PAGES.CONTRACTS.MEMBER_INFO }}</h3>
          <div class="member-info-card">
            <span class="avatar avatar--lg">{{ contract.member?.fullName?.[0] || '?' }}</span>
            <div class="member-details">
              <h4 class="member-name-large">{{ contract.member?.fullName }}</h4>
              <code class="member-code">{{ contract.member?.memberCode }}</code>
              <div class="member-contact">
                <span v-if="contract.member?.phone">{{ contract.member.phone }}</span>
                <span v-if="contract.member?.email" class="text-secondary">{{ contract.member.email }}</span>
              </div>
            </div>
          </div>
        </section>

        <!-- Plan Info -->
        <section class="card card-pad span-4">
          <h3 class="card-title">{{ PAGES.CONTRACTS.PLAN_INFO }}</h3>
          <dl class="info-grid">
            <div class="info-item">
              <dt>{{ PAGES.CONTRACTS.PLAN_TYPE }}</dt>
              <dd>{{ getPlanTypeLabel(contract.plan?.planType || '') }}</dd>
            </div>
            <div v-if="contract.plan?.planType === 'TIME_BASED'" class="info-item">
              <dt>{{ PAGES.CONTRACTS.PLAN_DURATION }}</dt>
              <dd>{{ contract.plan?.durationMonths ? `${contract.plan.durationMonths} ${PAGES.CONTRACTS.MONTHS}` : '—' }}</dd>
            </div>
            <div class="info-item">
              <dt>{{ PAGES.CONTRACTS.ALLOW_PAUSE }}</dt>
              <dd><span :class="['badge badge--dot', contract.plan?.allowPause ? 'badge-success' : '']">{{ contract.plan?.allowPause ? LABELS.YES : LABELS.NO }}</span></dd>
            </div>
            <div class="info-item">
              <dt>{{ PAGES.CONTRACTS.ALLOW_TRANSFER }}</dt>
              <dd><span :class="['badge badge--dot', contract.plan?.allowTransfer ? 'badge-success' : '']">{{ contract.plan?.allowTransfer ? LABELS.YES : LABELS.NO }}</span></dd>
            </div>
            <div v-if="contract.remainingCounts != null" class="info-item">
              <dt>{{ PAGES.CONTRACTS.REMAINING_COUNTS }}</dt>
              <dd class="count-remaining">{{ contract.remainingCounts }}<template v-if="contract.soldCounts != null"> / {{ contract.soldCounts }}</template></dd>
            </div>
          </dl>
        </section>

        <!-- Contract Details -->
        <section class="card card-pad span-4">
          <h3 class="card-title">{{ PAGES.CONTRACTS.CONTRACT_DETAILS }}</h3>
          <dl class="info-grid">
            <div class="info-item">
              <dt>{{ PAGES.CONTRACTS.SIGN_DATE }}</dt>
              <dd>{{ formatDate(contract.signDate) }}</dd>
            </div>
            <div class="info-item">
              <dt>{{ PAGES.CONTRACTS.ORIGINAL_END_DATE }}</dt>
              <dd>{{ formatDate(contract.originalEndDate) }}</dd>
            </div>
            <div class="info-item">
              <dt>{{ PAGES.CONTRACTS.BRANCH }}</dt>
              <dd>{{ contract.branch?.name || '—' }}</dd>
            </div>
            <div class="info-item">
              <dt>{{ PAGES.CONTRACTS.SALES_PERSON }}</dt>
              <dd>{{ contract.salesPerson?.fullName || '—' }}</dd>
            </div>
          </dl>
          <div v-if="contract.coupon" class="notes-section" data-testid="contract-coupon">
            <label>{{ PAGES.CONTRACTS.COUPON }}</label>
            <p>{{ contract.coupon.name }}（{{ contract.coupon.code }}）{{ PAGES.CONTRACTS.COUPON_DISCOUNT }} {{ formatCurrency(contract.coupon.discountAmount) }}</p>
          </div>
          <div v-if="contract.notes" class="notes-section">
            <label>{{ MESSAGES.FORM.NOTES }}</label>
            <p>{{ contract.notes }}</p>
          </div>
        </section>
      </div>
    </template>

    <div v-else class="card">
      <EmptyState title="無法載入合約" description="合約可能不存在，或您沒有權限查看" />
      <div class="retry">
        <button type="button" class="btn btn-secondary" @click="router.back()">{{ MESSAGES.ACTIONS.BACK }}</button>
        <button type="button" class="btn btn-primary" data-testid="retry-contract" @click="loadContract">重試</button>
      </div>
    </div>

    <!-- Pause Modal -->
    <Teleport to="body">
      <div v-if="showPauseModal" class="modal-overlay" @click.self="showPauseModal = false">
        <div class="modal-content glass-card">
          <div class="modal-icon modal-icon-warning">
            <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="14" y="4" width="4" height="16" rx="1" /><rect x="6" y="4" width="4" height="16" rx="1" />
            </svg>
          </div>
          <h3 class="modal-title">{{ PAGES.CONTRACTS.PAUSE_CONTRACT }}</h3>
          <p class="modal-desc text-secondary">{{ isPastRefundDeadline(pauseForm.startDate) ? PAGES.CONTRACTS.PAUSE_HINT_LATE : PAGES.CONTRACTS.PAUSE_HINT }}</p>

          <div class="modal-form">
            <div class="input-group">
              <label class="input-label">{{ PAGES.CONTRACTS.PAUSE_START }}</label>
              <input v-model="pauseForm.startDate" type="date" class="input" :max="toLocalDateString()" data-testid="pause-start" />
            </div>
            <div class="input-group">
              <label class="input-label">{{ PAGES.CONTRACTS.PAUSE_END }}</label>
              <input v-model="pauseForm.endDate" type="date" class="input" :min="pauseForm.startDate" />
            </div>
            <div class="input-group">
              <label class="input-label">{{ MESSAGES.FORM.REASON }}</label>
              <textarea v-model="pauseForm.reason" class="input" rows="3" :placeholder="PAGES.CONTRACTS.PAUSE_REASON_PLACEHOLDER"></textarea>
            </div>
            <p v-if="pausePreviewLoading" class="text-secondary" role="status">查詢暫停期間的教練課中…</p>
            <p v-else-if="pausePreviewError" class="text-error" role="alert" data-testid="pause-preview-error">{{ pausePreviewError }}</p>
            <div v-else-if="pausePreviewDates.length > 0" class="pause-preview" data-testid="pause-preview-list">
              <p class="pause-preview__title">暫停期間的 {{ pausePreviewDates.length }} 堂教練課會取消</p>
              <ul class="pause-preview__dates">
                <li v-for="d in pausePreviewDates" :key="d">{{ d }}</li>
              </ul>
            </div>
          </div>

          <div class="modal-actions">
            <button class="btn btn-secondary" @click="showPauseModal = false">{{ MESSAGES.FORM.CANCEL }}</button>
            <button class="btn btn-warning" :disabled="isProcessing || !isPauseRangeValid || pausePreviewLoading || !!pausePreviewError" @click="handlePause">
              {{ isProcessing ? MESSAGES.ACTIONS.PROCESSING : PAGES.CONTRACTS.CONFIRM_PAUSE }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Coupon Modal -->
    <Teleport to="body">
      <div v-if="showCouponModal" class="modal-overlay" @click.self="showCouponModal = false">
        <div class="modal-content glass-card">
          <h3 class="modal-title">{{ PAGES.CONTRACTS.APPLY_COUPON }}</h3>
          <p class="modal-desc text-secondary">{{ PAGES.CONTRACTS.COUPON_HINT }}</p>
          <div class="modal-form">
            <div class="input-group">
              <p v-if="review?.deliveredOn" class="alert alert--warning">金額改變後須重新交付合約供審閱。</p>
              <label class="input-label" for="coupon-code">{{ PAGES.CONTRACTS.COUPON_CODE }}</label>
              <div class="transfer-search">
                <input
                  id="coupon-code"
                  v-model="couponCode"
                  class="input"
                  maxlength="20"
                  autocomplete="off"
                  @input="couponCheck = null"
                  @keydown.enter.prevent="checkCoupon"
                />
                <button class="btn btn-secondary" data-testid="check-coupon" :disabled="isProcessing || !couponCode.trim()" @click="checkCoupon">{{ running === 'coupon' ? MESSAGES.ACTIONS.PROCESSING : PAGES.CONTRACTS.CHECK_COUPON }}</button>
              </div>
              <span v-if="couponCheck && !couponCheck.valid" class="input-hint text-error" role="alert">{{ couponCheck.reason }}</span>
            </div>
            <div v-if="couponCheck?.valid" class="extend-preview" data-testid="coupon-preview">
              <div class="preview-row">
                <span class="preview-label">{{ PAGES.CONTRACTS.COUPON_DISCOUNT }}</span>
                <span class="preview-value">{{ formatCurrency(couponCheck.discountAmount ?? 0) }}</span>
              </div>
              <div class="preview-arrow">→</div>
              <div class="preview-row">
                <span class="preview-label">{{ PAGES.CONTRACTS.AMOUNT_AFTER_COUPON }}</span>
                <span class="preview-value highlight">{{ formatCurrency(couponCheck.finalAmount ?? 0) }}</span>
              </div>
            </div>
          </div>
          <div class="modal-actions">
            <button class="btn btn-secondary" @click="showCouponModal = false">{{ MESSAGES.FORM.CANCEL }}</button>
            <button class="btn btn-primary" data-testid="redeem-coupon" :disabled="isProcessing || !couponCheck?.valid" @click="handleRedeemCoupon">
              {{ isProcessing ? MESSAGES.ACTIONS.PROCESSING : PAGES.CONTRACTS.APPLY_COUPON }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Resume Modal -->
    <Teleport to="body">
      <div v-if="showResumeModal" class="modal-overlay" @click.self="showResumeModal = false">
        <div class="modal-content glass-card">
          <div class="modal-icon modal-icon-success">
            <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="6 3 20 12 6 21 6 3" />
            </svg>
          </div>
          <h3 class="modal-title">{{ PAGES.CONTRACTS.RESUME_CONTRACT }}</h3>
          <p class="modal-desc text-secondary">{{ PAGES.CONTRACTS.CONFIRM_RESUME_QUESTION }}</p>

          <div class="modal-actions">
            <button class="btn btn-secondary" @click="showResumeModal = false">{{ MESSAGES.FORM.CANCEL }}</button>
            <button class="btn btn-primary" :disabled="isProcessing" @click="handleResume">
              {{ isProcessing ? MESSAGES.ACTIONS.PROCESSING : PAGES.CONTRACTS.CONFIRM_RESUME }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Transfer Modal -->
    <Teleport to="body">
      <div v-if="showTransferModal" class="modal-overlay" @click.self="showTransferModal = false">
        <div class="modal-content glass-card">
          <h3 class="modal-title">{{ PAGES.CONTRACTS.TRANSFER_CONTRACT }}</h3>
          <p class="modal-desc text-secondary">{{ PAGES.CONTRACTS.TRANSFER_HINT }}</p>

          <div class="modal-form">
            <div v-if="transferForm.member" class="transfer-selected" data-testid="transfer-selected">
              <div>
                <span class="input-label">{{ PAGES.CONTRACTS.TRANSFER_SELECTED }}</span>
                <p class="transfer-member-name">
                  {{ transferForm.member.fullName }}
                  <code class="member-code">{{ transferForm.member.memberCode }}</code>
                </p>
              </div>
              <button class="btn btn-ghost btn-small" @click="transferForm.member = null">{{ PAGES.CONTRACTS.TRANSFER_CHANGE_MEMBER }}</button>
            </div>
            <div v-else class="input-group">
              <label class="input-label">{{ PAGES.CONTRACTS.SEARCH_TARGET_MEMBER }}</label>
              <div class="transfer-search">
                <input
                  v-model="transferForm.search"
                  type="search"
                  class="input"
                  data-testid="transfer-search"
                  :placeholder="PAGES.CONTRACTS.SEARCH_MEMBER_PLACEHOLDER"
                  @keydown.enter.prevent="searchRecipients"
                />
                <button class="btn btn-secondary" :disabled="!transferForm.search.trim()" @click="searchRecipients">{{ MESSAGES.FORM.SEARCH }}</button>
              </div>
              <ul v-if="transferResults.length" class="transfer-results">
                <li v-for="m in transferResults" :key="m.id">
                  <button class="transfer-result" data-testid="transfer-result" @click="transferForm.member = m">
                    <span>{{ m.fullName }}</span>
                    <span class="text-tertiary">{{ m.memberCode }} · {{ m.phone || PAGES.CONTRACTS.NO_PHONE }}</span>
                  </button>
                </li>
              </ul>
              <p v-else-if="hasSearchedRecipient" class="text-secondary">{{ PAGES.CONTRACTS.NO_MEMBER_FOUND }}</p>
            </div>

            <div class="input-group">
              <label class="input-label">{{ PAGES.CONTRACTS.TRANSFER_FEE }}</label>
              <input v-model.number="transferForm.fee" type="number" min="0" class="input" data-testid="transfer-fee" />
              <span class="input-hint text-tertiary">{{ PAGES.CONTRACTS.TRANSFER_FEE_HINT }}</span>
            </div>
            <div v-if="transferForm.fee > 0" class="input-group">
              <label class="input-label">{{ PAGES.CONTRACTS.TRANSFER_FEE_METHOD }}</label>
              <select v-model="transferForm.feeMethod" class="input" data-testid="transfer-fee-method">
                <option v-for="(label, method) in LABELS.PAYMENT_METHOD" :key="method" :value="method">{{ label }}</option>
              </select>
            </div>
            <div class="input-group">
              <label class="input-label">{{ PAGES.CONTRACTS.TRANSFER_REASON }}</label>
              <textarea v-model="transferForm.reason" class="input" rows="2" :placeholder="PAGES.CONTRACTS.TRANSFER_REASON_PLACEHOLDER"></textarea>
            </div>
          </div>

          <div class="modal-actions">
            <button class="btn btn-secondary" @click="showTransferModal = false">{{ MESSAGES.FORM.CANCEL }}</button>
            <button
              class="btn btn-primary"
              data-testid="confirm-transfer"
              :disabled="isProcessing || !transferForm.member || !isTransferFeeValid"
              @click="handleTransfer"
            >
              {{ isProcessing ? MESSAGES.ACTIONS.PROCESSING : PAGES.CONTRACTS.CONFIRM_TRANSFER }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <ContractSignDialog
      v-if="showSignModal && contract"
      :contract-id="contract.id" :member-id="contract.memberId"
      @close="showSignModal = false" @signed="signed"
    />

    <!-- Terminate Modal -->
    <Teleport to="body">
      <div v-if="showTerminateModal" class="modal-overlay" @click.self="showTerminateModal = false">
        <div class="modal-content glass-card">
          <div class="modal-icon modal-icon-error">
            <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10" /><path d="m15 9-6 6" /><path d="m9 9 6 6" />
            </svg>
          </div>
          <h3 class="modal-title">{{ PAGES.CONTRACTS.TERMINATE_CONTRACT }}</h3>
          <p class="modal-desc text-secondary">{{ PAGES.CONTRACTS.TERMINATE_HINT }}</p>

          <div class="modal-form">
            <div class="input-group">
              <label class="input-label">{{ PAGES.CONTRACTS.TERMINATE_REASON }}</label>
              <textarea
                v-model="terminateForm.reason"
                class="input"
                rows="3"
                :placeholder="PAGES.CONTRACTS.TERMINATE_REASON_PLACEHOLDER"
              ></textarea>
            </div>
            <div v-if="isStoreManager" class="input-group">
              <label class="input-label">{{ PAGES.CONTRACTS.REFUND_AMOUNT }}</label>
              <div class="amount-input">
                <span class="currency">NT$</span>
                <input
                  v-model.number="terminateForm.refundAmount"
                  type="number"
                  class="input"
                  min="0"
                  :max="contract?.paidAmount || 0"
                />
              </div>
              <span v-if="isRefundValid" class="input-hint text-tertiary">
                {{ PAGES.CONTRACTS.NO_REFUND }}：0 · {{ PAGES.CONTRACTS.REFUND_MAX }} {{ formatCurrency(contract?.paidAmount ?? 0) }}
              </span>
              <span v-else class="input-hint text-error" data-testid="refund-error">
                {{ PAGES.CONTRACTS.REFUND_EXCEEDS_PAID }} {{ formatCurrency(contract?.paidAmount ?? 0) }}
              </span>
            </div>
            <div v-if="isStoreManager && terminateForm.refundAmount > 0" class="input-group">
              <label class="input-label">{{ PAGES.PAYMENTS.PAYMENT_METHOD }}</label>
              <select v-model="terminateForm.refundMethod" class="input">
                <option value="CASH">{{ LABELS.PAYMENT_METHOD.CASH }}</option>
                <option value="CREDIT_CARD">{{ LABELS.PAYMENT_METHOD.CREDIT_CARD }}</option>
                <option value="LINE_PAY">{{ LABELS.PAYMENT_METHOD.LINE_PAY }}</option>
                <option value="BANK_TRANSFER">{{ LABELS.PAYMENT_METHOD.BANK_TRANSFER }}</option>
              </select>
            </div>
            <div v-if="refundIsLate" class="input-group">
              <label class="input-label" for="late-reason">例外退款原因（必填）</label>
              <textarea id="late-reason" v-model="terminateForm.lateReason" class="input" rows="2" maxlength="200" data-testid="late-reason"></textarea>
              <span class="input-hint text-secondary" data-testid="refund-deadline">可退費期限已於 {{ contract?.endDate }} 屆滿，僅限停業、教練離職等可歸責場館的情況退款。</span>
            </div>
          </div>

          <div class="modal-actions">
            <button class="btn btn-secondary" @click="showTerminateModal = false">{{ MESSAGES.FORM.CANCEL }}</button>
            <button class="btn btn-danger" :disabled="isProcessing || !canTerminateNow" @click="handleTerminate">
              {{ isProcessing ? MESSAGES.ACTIONS.PROCESSING : PAGES.CONTRACTS.CONFIRM_TERMINATE }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Extend Modal -->
    <Teleport to="body">
      <div v-if="showExtendModal" class="modal-overlay" @click.self="showExtendModal = false">
        <div class="modal-content glass-card">
          <div class="modal-icon modal-icon-accent">
            <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M8 2v4" /><path d="M16 2v4" /><rect width="18" height="18" x="3" y="4" rx="2" /><path d="M3 10h18" /><path d="M16 16h2" /><path d="M16 12h2" />
            </svg>
          </div>
          <h3 class="modal-title">{{ PAGES.CONTRACTS.EXTEND_CONTRACT }}</h3>
          <p class="modal-desc text-secondary">{{ PAGES.CONTRACTS.EXTEND_HINT }}</p>

          <div class="modal-form">
            <div class="input-group">
              <label class="input-label">{{ PAGES.CONTRACTS.EXTEND_DAYS }}</label>
              <input
                v-model.number="extendForm.days"
                type="number"
                class="input"
                min="1"
                :placeholder="PAGES.CONTRACTS.EXTEND_DAYS_PLACEHOLDER"
              />
            </div>
            <div v-if="extendedEndDate" class="extend-preview">
              <div class="preview-row">
                <span class="preview-label">{{ PAGES.CONTRACTS.ORIGINAL_END_DATE }}</span>
                <span class="preview-value">{{ formatDate(contract?.endDate) }}</span>
              </div>
              <div class="preview-arrow">→</div>
              <div class="preview-row">
                <span class="preview-label">{{ PAGES.CONTRACTS.NEW_END_DATE }}</span>
                <span class="preview-value highlight">{{ formatDate(extendedEndDate) }}</span>
              </div>
            </div>
            <div class="input-group">
              <label class="input-label">{{ PAGES.CONTRACTS.EXTEND_REASON }}</label>
              <textarea
                v-model="extendForm.reason"
                class="input"
                rows="2"
                :placeholder="PAGES.CONTRACTS.EXTEND_REASON_PLACEHOLDER"
              ></textarea>
            </div>
          </div>

          <div class="modal-actions">
            <button class="btn btn-secondary" @click="showExtendModal = false">{{ MESSAGES.FORM.CANCEL }}</button>
            <button
              class="btn btn-primary"
              :disabled="isProcessing || !isExtendValid"
              @click="handleExtend"
            >
              {{ isProcessing ? MESSAGES.ACTIONS.PROCESSING : PAGES.CONTRACTS.CONFIRM_EXTEND }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.contract-detail-page {
  max-width: 1200px;
  margin: 0 auto;
}

/* Loading */
.loading-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: var(--space-3xl);
}

.loading-spinner-large {
  width: 40px;
  height: 40px;
  border: 3px solid var(--color-border);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.retry {
  display: flex;
  justify-content: center;
  gap: var(--space-sm);
  padding-bottom: var(--space-lg);
}

/* Header */
.page-header {
  align-items: flex-start;
  flex-wrap: wrap;
}

.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: -6px;
  padding: 4px 10px 4px 4px;
  border: none;
  background: transparent;
  color: var(--color-accent);
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  border-radius: var(--radius-full);
}

.back-btn:hover {
  background: var(--color-accent-light);
}

.acts {
  display: flex;
  gap: var(--space-sm);
  flex-wrap: wrap;
  justify-content: flex-end;
}

/* Contract Hero */
.hero-c {
  display: grid;
  grid-template-columns: 1.25fr 1fr;
  gap: 40px;
  padding: var(--space-xl);
  margin-bottom: var(--space-md);
}

.hero-c__top {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}

.code-ink {
  font: 500 12px var(--font-mono);
  background: rgba(255, 255, 255, 0.12);
  color: #f5f5f7;
  padding: 3px 9px;
  border-radius: 8px;
}

.hero-title {
  color: inherit;
  font-size: 34px;
  line-height: 1.15;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.hero-who {
  margin-top: 6px;
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: 14px;
  color: rgba(245, 245, 247, 0.72);
}

.payments-section { align-self: start; }
.hero-c .badge-success { color: #5ee08a; background: rgba(48, 209, 88, 0.18); }
.hero-c .badge-error { color: #ff8a82; background: rgba(255, 69, 58, 0.22); }
.hero-c .badge-warning { color: #ffc266; background: rgba(255, 159, 10, 0.2); }

.hero-who a {
  color: #6cb6ff;
  font-weight: 500;
  text-decoration: none;
}

.period {
  margin-top: 28px;
}

.period__row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 10px;
}

.period .display-number {
  font-size: 56px;
}

.bar {
  height: 8px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
}

.bar > span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: #30d158;
  transition: width 700ms var(--ease-out);
}

.bar--pay > span {
  background: #0a84ff;
}

.dates {
  display: flex;
  justify-content: space-between;
  margin-top: 8px;
  font-size: 12px;
  color: rgba(245, 245, 247, 0.66);
  font-variant-numeric: tabular-nums;
}

.hero-c__r {
  padding-left: 40px;
  border-left: 1px solid rgba(255, 255, 255, 0.12);
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 12px;
}

.hero-c__r .display-number {
  font-size: 52px;
}

.hero-c__pay {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
  color: rgba(245, 245, 247, 0.72);
  font-variant-numeric: tabular-nums;
}

.hero-c__pay b {
  color: #fff;
}

.self-start {
  align-self: flex-start;
}

/* Bento */
.detail-bento {
  margin-bottom: var(--space-xl);
}

.side-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}

.card-title,
.section-title {
  font-size: 17px;
  font-weight: 600;
  color: var(--color-text-primary);
  margin-bottom: var(--space-md);
}

/* Member Info Card */
.member-info-card {
  display: flex;
  align-items: center;
  gap: var(--space-md);
}

.member-details {
  flex: 1;
  min-width: 0;
}

.member-name-large {
  font-size: 18px;
  font-weight: 600;
  margin-bottom: var(--space-xs);
}

.member-code {
  font: 500 12px var(--font-mono);
  padding: 2px 8px;
  background: var(--color-bg-tertiary);
  border-radius: 8px;
  color: var(--color-text-secondary);
}

.member-contact {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: var(--space-sm);
  font-size: 14px;
}

/* Info Grid */
.info-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px 20px;
  margin: 0;
}

.info-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.info-item dt {
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
}

.info-item dd {
  margin: 0;
  font-size: 15px;
  font-weight: 500;
  color: var(--color-text-primary);
}

.text-success { color: var(--color-success-ink); }

.count-remaining {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--color-accent);
}

/* Notes Section */
.notes-section {
  margin-top: var(--space-lg);
  padding-top: var(--space-md);
  border-top: 1px solid var(--color-divider);
}

.notes-section label {
  display: block;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
  margin-bottom: var(--space-sm);
}

.notes-section p {
  font-size: 15px;
  color: var(--color-text-secondary);
  line-height: 1.6;
}

/* Signature Preview */
.signature-preview {
  background: #fff;
  border-radius: var(--radius-lg);
  padding: 14px;
  display: grid;
  place-items: center;
  min-height: 110px;
  margin-bottom: var(--space-sm);
}

.signature-preview img {
  max-width: 100%;
  max-height: 160px;
}

/* Change log timeline */
.logs-timeline {
  list-style: none;
  margin: 0;
  padding: 0;
}

.log-item {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 0 0 18px 24px;
}

.log-item:last-child {
  padding-bottom: 0;
}

.log-item::before {
  content: '';
  position: absolute;
  left: 0;
  top: 5px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--color-accent-fill);
}

.log-item::after {
  content: '';
  position: absolute;
  left: 5px;
  top: 20px;
  bottom: -4px;
  width: 2px;
  border-radius: 2px;
  background: var(--color-bg-tertiary);
}

.log-item:last-child::after {
  display: none;
}

.log-type-badge {
  padding: 2px 10px;
  border-radius: var(--radius-full);
  font-size: 13px;
  font-weight: 500;
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
}

.log-pause,
.log-class_used {
  background: var(--color-warning-light);
  color: var(--color-warning-ink);
}

.log-extension,
.log-resume {
  background: var(--color-success-light);
  color: var(--color-success-ink);
}

.log-transfer,
.log-extend {
  background: var(--color-accent-light);
  color: var(--color-accent-ink);
}

.log-cancel {
  background: var(--color-error-light);
  color: var(--color-error-ink);
}

.log-renewal {
  background: var(--pastel-lavender);
  color: var(--pastel-lavender-ink);
}

.log-content {
  flex: 1;
}

.log-dates {
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.log-days,
.log-reason {
  font-size: 14px;
  margin-top: 2px;
}

.log-meta {
  display: flex;
  gap: var(--space-md);
  margin-top: var(--space-xs);
  font-size: 12px;
  color: var(--color-text-secondary);
}

/* Payments Section */
.pay-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-md);
}

.pay-head .section-title {
  margin-bottom: 0;
}

.payments-list {
  display: flex;
  flex-direction: column;
}

.payment-item {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  padding: 12px 0;
  border-bottom: 1px solid var(--color-divider);
}

.payment-item:last-child {
  border-bottom: 0;
}

.payment-not-received {
  opacity: 0.72;
}

.payment-type {
  padding: 4px 12px;
  border-radius: var(--radius-full);
  font-size: 13px;
  font-weight: 500;
}

.payment-income {
  background: var(--color-success-light);
  color: var(--color-success-ink);
}

.payment-refund {
  background: var(--color-error-light);
  color: var(--color-error-ink);
}

.payment-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.payment-amount {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.payment-method {
  font-size: 13px;
}

.empty-payments {
  padding: var(--space-xl) 0;
  text-align: center;
}

/* Modal */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  animation: fadeIn 0.2s var(--ease-out);
}

@keyframes fadeIn {
  from { opacity: 0; }
}

.modal-content {
  width: 100%;
  max-width: 440px;
  max-height: calc(100dvh - 2 * var(--space-lg));
  overflow-y: auto;
  padding: var(--space-xl);
  margin: var(--space-lg);
  text-align: center;
  animation: modalIn 0.3s var(--ease-spring);
}

@keyframes modalIn {
  from { opacity: 0; transform: scale(0.95); }
}

.modal-icon {
  width: 64px;
  height: 64px;
  border-radius: var(--radius-full);
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0 auto var(--space-lg);
}

.modal-icon-warning {
  background: rgba(255, 159, 10, 0.15);
  color: var(--color-warning);
}

.modal-icon-success {
  background: rgba(52, 199, 89, 0.15);
  color: var(--color-success);
}

.modal-icon-accent {
  background: var(--color-accent-light);
  color: var(--color-accent-ink);
}

.modal-title {
  font-size: 20px;
  font-weight: 600;
  margin-bottom: var(--space-sm);
}

.modal-desc {
  font-size: 15px;
  margin-bottom: var(--space-xl);
}

.modal-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
  text-align: left;
  margin-bottom: var(--space-xl);
}

.modal-form .input {
  width: 100%;
}

.modal-form textarea {
  resize: vertical;
  min-height: 80px;
}

.modal-actions {
  display: flex;
  gap: var(--space-md);
  justify-content: center;
}

.btn-warning {
  background: var(--color-warning);
  color: #000;
}

/* New Action Buttons */
.btn-accent {
  background: var(--color-accent-fill);
  color: white;
}

.btn-accent:hover {
  background: #005bb5;
}

/* Error Modal Icon */
.modal-icon-error {
  background: rgba(255, 59, 48, 0.15);
  color: var(--color-error);
}

/* Amount Input */
.amount-input {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.amount-input .currency {
  font-weight: 500;
  color: var(--color-text-secondary);
}

.amount-input .input {
  flex: 1;
}

.input-hint {
  font-size: 12px;
  margin-top: var(--space-xs);
}

/* Extend Preview */
.extend-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-lg);
  padding: var(--space-lg);
  background: var(--color-bg-secondary);
  border-radius: var(--radius-lg);
  margin: var(--space-md) 0;
}

.preview-row {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-xs);
}

.preview-label {
  font-size: 12px;
  color: var(--color-text-tertiary);
}

.preview-value {
  font-size: 15px;
  font-weight: 500;
}

.preview-value.highlight {
  color: var(--color-accent);
  font-size: 17px;
}

.preview-arrow {
  font-size: 20px;
  color: var(--color-text-tertiary);
}

/* Signature status + action */
.signature-card { display: flex; flex-direction: column; gap: 10px; overflow-wrap: anywhere; }
.review-date { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.signature-status {
  margin: 0;
  font-size: 15px;
}

.signature-action {
  margin-top: 12px;
}

/* Transfer modal */
.transfer-search {
  display: flex;
  gap: var(--space-sm);
}

.transfer-search .input {
  flex: 1;
}

.transfer-results {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 220px;
  overflow-y: auto;
}

.transfer-result {
  width: 100%;
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border: none;
  border-radius: var(--radius-md);
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 200ms ease-out;
}

.transfer-result:hover {
  background: var(--color-accent-light);
}

.transfer-selected {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-radius: var(--radius-lg);
  background: var(--color-accent-light);
}

.transfer-member-name {
  margin: 4px 0 0;
  font-weight: 600;
}

.input-hint {
  font-size: 13px;
}

.pause-preview {
  padding: 12px 16px;
  border-radius: var(--radius-md);
  background: var(--color-bg-tertiary);
}

.pause-preview__title {
  margin: 0 0 8px;
  font-weight: 600;
}

.pause-preview__dates {
  margin: 0;
  padding-inline-start: 1.25rem;
  display: grid;
  gap: 4px;
  max-height: 160px;
  overflow-y: auto;
}

.modal-wide {
  max-width: 560px;
}

/* Responsive */
@media (max-width: 900px) {
  .hero-c {
    grid-template-columns: 1fr;
    gap: var(--space-lg);
  }

  .hero-c__r {
    padding-left: 0;
    border-left: 0;
  }
}

@media (max-width: 768px) {
  .info-grid {
    grid-template-columns: 1fr;
  }

  .acts {
    width: 100%;
    justify-content: flex-start;
  }
}
</style>
