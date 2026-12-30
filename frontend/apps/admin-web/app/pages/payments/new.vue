<script lang="ts">

/** YYYY-MM-DD of the viewer's local calendar day */
const localIsoDate = (date: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
</script>

<script setup lang="ts">
import { useStoreManager } from '~/composables/useStoreManager'
import { formatCurrency } from '@gym-nexus/shared/utils'
import { useMemberPicker } from '~/composables/useMemberPicker'
import { MESSAGES, PAGES, LABELS, STATUS } from '~/constants'
import type { PaymentMethod, PaymentType } from '~/types/schema'
import type { PayableContract } from '~/composables/usePayments'
import { pastRefundDeadline } from '~/utils/refund-deadline'
import { currentInstalment, isScheduled, totalOutstanding, useReceivables, type ReceivableState } from '~/composables/useReceivables'
// Validation rules are auto-imported from @gym-nexus/ui/composables/useFormValidation

const { isStoreManager } = useStoreManager()

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const presetContractId = typeof route.query.contract === 'string' ? route.query.contract : ''
const router = useRouter()
const { createPayment, fetchMemberContracts } = usePayments()
const { ofContract } = useReceivables()
const { branches, fetchBranches } = useBranches()

const isLoading = ref(true)
const isSubmitting = ref(false)

const form = reactive({
  memberId: route.query.member as string || '',
  contractId: presetContractId,
  amount: 0,
  paymentMethod: 'CASH' as PaymentMethod,
  paymentType: 'INCOME' as PaymentType,
  paymentDate: localIsoDate(new Date()),
  branchId: '',
  notes: '',
  lateReason: ''
})

type MemberContract = PayableContract & { receivables: ReceivableState[] }
const memberContracts = ref<MemberContract[]>([])

// Form validation - 使用 composable
const { errors, validate, setError, clearErrors } = useFormValidation<typeof form>()

// Values are the backend enum (POST /api/payments paymentMethod)
const paymentMethods: Array<{ value: PaymentMethod; label: string }> = [
  { value: 'CASH', label: LABELS.PAYMENT_METHOD.CASH },
  { value: 'CREDIT_CARD', label: LABELS.PAYMENT_METHOD.CREDIT_CARD },
  { value: 'LINE_PAY', label: LABELS.PAYMENT_METHOD.LINE_PAY },
  { value: 'BANK_TRANSFER', label: LABELS.PAYMENT_METHOD.BANK_TRANSFER }
]

// The members API answers in camelCase; the shared Member type still lists snake_case too
type MemberOption = { id: string; fullName?: string; full_name?: string; memberCode?: string; member_code?: string }
const memberName = (m?: MemberOption) => m?.fullName ?? m?.full_name ?? ''
const memberCode = (m?: MemberOption) => m?.memberCode ?? m?.member_code ?? ''

const { members, query: memberQuery, loadOptions } = useMemberPicker(() => form.memberId)
const selectedMember = computed(() => (members.value as MemberOption[]).find(m => m.id === form.memberId))
// Same rules as POST /api/payments: only a contract with instalments can still be collected when it is not active
const isCollectible = (contract: MemberContract) => isScheduled(contract.receivables)
  ? totalOutstanding(contract.receivables) > 0 && (['ACTIVE', 'PAUSED'].includes(contract.status) || isStoreManager.value)
  : contract.status === 'ACTIVE' && contract.paidAmount < contract.totalAmount
const availableContracts = computed(() => memberContracts.value.filter(contract =>
  form.paymentType === 'REFUND' ? contract.status === 'ACTIVE' : isCollectible(contract)))
const selectedContract = computed(() => availableContracts.value.find(c => c.id === form.contractId))
const remainingAmount = (c: MemberContract) => isScheduled(c.receivables)
  ? totalOutstanding(c.receivables)
  : Math.max(Math.round(c.totalAmount * 100) - Math.round(c.paidAmount * 100), 0) / 100
/** Money goes to the earliest unpaid instalment, one instalment per receipt */
const instalment = computed(() => {
  const states = selectedContract.value?.receivables ?? []
  const row = form.paymentType === 'INCOME' && isScheduled(states) ? currentInstalment(states) : undefined
  return row && { ...row, limit: Number(row.outstanding), label: row.id ? `第 ${states.filter(s => s.id).indexOf(row) + 1} 期・${row.dueDate} 到期` : '未排期' }
})
const refundIsLate = computed(() => form.paymentType === 'REFUND' && !!selectedContract.value
  && pastRefundDeadline({ endDate: selectedContract.value.endDate, planType: selectedContract.value.plan?.planType }))
const exactMoney = (value: number) => formatCurrency(value, { maximumFractionDigits: 2 })

const loadMemberContracts = async (memberId: string) => {
  const contracts = memberId ? await fetchMemberContracts(memberId) : []
  let failed = false
  const rows = await Promise.all(contracts.map(async contract => ({
    ...contract,
    receivables: contract.paidAmount < contract.totalAmount && !['DRAFT', 'TRANSFERRED'].includes(contract.status)
      ? await ofContract(contract.id).catch(() => {
          failed = true
          return []
        })
      : []
  })))
  if (form.memberId !== memberId) return
  memberContracts.value = rows
  if (failed) useToast().error('分期資料載入失敗，請重新整理後再收款')
}

watch(availableContracts, (options) => {
  if (options.some(c => c.id === form.contractId)) return
  const preset = options.find(c => c.id === presetContractId)
  form.contractId = preset?.id ?? (options.length === 1 ? options[0]!.id : '')
})

// 當選擇會員時，載入該會員的合約
watch(() => form.memberId, (memberId) => loadMemberContracts(memberId))

// 當選擇合約時：收款預設帶入尚未付清的金額，分店預設為合約分店
watch([() => form.contractId, () => form.paymentType], () => {
  const contract = selectedContract.value
  if (!contract) return
  if (form.paymentType === 'INCOME') form.amount = instalment.value?.limit ?? remainingAmount(contract)
  if (contract.branchId && branches.value.some(b => b.id === contract.branchId)) {
    form.branchId = contract.branchId
  }
})

onMounted(async () => {
  isLoading.value = true
  try {
    await Promise.all([
      loadOptions(),
      fetchBranches(),
      form.memberId ? loadMemberContracts(form.memberId) : Promise.resolve()
    ])

    const contractBranch = selectedContract.value?.branchId
    if (contractBranch && branches.value.some(b => b.id === contractBranch)) {
      form.branchId = contractBranch
    } else if (branches.value.length > 0 && !form.branchId) {
      // 預設選擇第一個分店
      form.branchId = branches.value[0]!.id
    }
    if (selectedContract.value && form.paymentType === 'INCOME' && !form.amount) {
      form.amount = instalment.value?.limit ?? remainingAmount(selectedContract.value)
    }
  } finally {
    isLoading.value = false
  }
})

const handleSubmit = async () => {
  if (isSubmitting.value) return
  clearErrors()

  const isValid = validate(form, {
    memberId: [required(PAGES.PAYMENTS.ERROR_SELECT_MEMBER)],
    contractId: [required(PAGES.PAYMENTS.ERROR_SELECT_CONTRACT)],
    amount: [
      positive(PAGES.PAYMENTS.ERROR_AMOUNT_POSITIVE),
      between(0.01, 99_999_999.99, '金額需介於 0.01 至 99,999,999.99 之間'),
      value => Number(value) === Number(Number(value).toFixed(2)) ? undefined : '金額最多兩位小數',
      value => instalment.value && Number(value) > instalment.value.limit ? `這期最多可收 ${exactMoney(instalment.value.limit)}` : undefined
    ],
    paymentDate: [
      required(PAGES.PAYMENTS.ERROR_SELECT_DATE),
      dateNotFuture('付款日期不能是未來日期')
    ],
    branchId: [required(PAGES.PAYMENTS.ERROR_SELECT_BRANCH)],
    lateReason: refundIsLate.value ? [required('請填寫例外退款原因')] : [],
    notes: [maxLength(500, '備註不能超過 500 個字')]
  })

  if (!isValid) return

  isSubmitting.value = true
  try {
    // Field names are exactly the backend createPaymentSchema (camelCase)
    const created = await createPayment({
      contractId: form.contractId,
      memberId: form.memberId,
      branchId: form.branchId,
      amount: form.amount,
      paymentMethod: form.paymentMethod,
      paymentType: form.paymentType,
      paymentDate: form.paymentDate,
      ...(instalment.value ? { receivableId: instalment.value.id } : {}),
      ...(refundIsLate.value ? { lateReason: form.lateReason.trim() } : {}),
      notes: form.notes || null
    })

    // createPayment already showed the backend's reason; stay on the form
    if (!created) {
      setError('submit', PAGES.PAYMENTS.ERROR_CREATE_FAILED)
      return
    }

    useToast().success(MESSAGES.SUCCESS.PAYMENT_CREATED)
    router.push('/payments')
  } finally {
    isSubmitting.value = false
  }
}


// Lucide paths per payment method (replaces emoji)
const methodIconPaths: Partial<Record<PaymentMethod, string[]>> = {
  CASH: ['M2 6h20v12H2z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  CREDIT_CARD: ['M2 5h20v14H2z', 'M2 10h20'],
  LINE_PAY: ['M7 2h10v20H7z', 'M12 18h.01'],
  BANK_TRANSFER: ['M3 22h18', 'M6 18v-7', 'M10 18v-7', 'M14 18v-7', 'M18 18v-7', 'M12 2 20 7H4z']
}
</script>

<template>
  <div class="page">
    <div v-if="isLoading" class="loading-container">
      <div class="loading-spinner-large" />
      <p class="text-secondary">{{ MESSAGES.ACTIONS.LOADING }}</p>
    </div>

    <template v-else>
      <button type="button" class="back" @click="router.back()">
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        {{ MESSAGES.ACTIONS.BACK }}
      </button>

      <header class="page-header">
        <div>
          <h1 class="page-header__title">{{ form.paymentType === 'INCOME' ? PAGES.PAYMENTS.ADD_PAYMENT : PAGES.PAYMENTS.ADD_REFUND }}</h1>
          <p class="page-header__subtitle">{{ PAGES.PAYMENTS.RECORD_INFO }}</p>
        </div>
        <div class="page-header__actions">
          <div class="segmented seg-type" role="group" aria-label="收款類型">
            <button type="button" :aria-pressed="form.paymentType === 'INCOME'" @click="form.paymentType = 'INCOME'">{{ LABELS.PAYMENT_TYPE.INCOME }}</button>
            <button v-if="isStoreManager" type="button" :aria-pressed="form.paymentType === 'REFUND'" @click="form.paymentType = 'REFUND'">{{ LABELS.PAYMENT_TYPE.REFUND }}</button>
          </div>
        </div>
      </header>

      <form class="card card--flush wrap" @submit.prevent="handleSubmit">
        <section class="form-section">
          <h2 class="form-section__title">{{ PAGES.PAYMENTS.MEMBER_CONTRACT }}</h2>
          <p class="form-section__desc">先選會員，再選擇要收款的合約</p>

          <div class="form-grid">
            <div class="field full">
              <label class="field__label req" for="pay-member">{{ PAGES.PAYMENTS.SELECT_MEMBER }}</label>
              <div class="search">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
                <input v-model="memberQuery" type="search" class="input" aria-label="搜尋會員" placeholder="搜尋姓名、會員編號或電話">
              </div>
              <select id="pay-member" v-model="form.memberId" class="select" :class="{ 'input--invalid': errors.memberId }">
                <option value="">{{ PAGES.PAYMENTS.SELECT_MEMBER_PLACEHOLDER }}</option>
                <option v-for="member in members" :key="member.id" :value="member.id">
                  {{ memberName(member) }} ({{ memberCode(member) }})
                </option>
              </select>
              <span v-if="errors.memberId" class="field__error">{{ errors.memberId }}</span>
            </div>

            <div class="field full">
              <label class="field__label req" for="pay-contract">{{ PAGES.PAYMENTS.RELATED_CONTRACT }}</label>
              <select
                id="pay-contract"
                v-model="form.contractId"
                class="select"
                :class="{ 'input--invalid': errors.contractId }"
                :disabled="!form.memberId || availableContracts.length === 0"
              >
                <option value="">{{ PAGES.PAYMENTS.SELECT_CONTRACT_PLACEHOLDER }}</option>
                <option v-for="contract in availableContracts" :key="contract.id" :value="contract.id">
                  {{ contract.contractNo }} - {{ contract.plan?.name }} ({{ formatCurrency(contract.totalAmount) }})
                </option>
              </select>
              <span v-if="errors.contractId" class="field__error">{{ errors.contractId }}</span>
              <span v-else-if="!form.memberId" class="field__hint">{{ PAGES.PAYMENTS.SELECT_MEMBER_FIRST }}</span>
              <span v-else-if="availableContracts.length === 0" class="field__hint">{{ memberContracts.length && form.paymentType === 'INCOME' ? PAGES.PAYMENTS.NO_COLLECTIBLE_CONTRACTS : PAGES.PAYMENTS.NO_MEMBER_CONTRACTS }}</span>
            </div>
          </div>

          <div v-if="selectedMember" class="rem">
            <div>
              <span>{{ PAGES.PAYMENTS.MEMBER }}</span>
              <b>{{ memberName(selectedMember) }}</b>
            </div>
            <div v-if="selectedContract">
              <span>{{ PAGES.PAYMENTS.CONTRACT_AMOUNT }}</span>
              <b>{{ formatCurrency(selectedContract.totalAmount) }}</b>
            </div>
            <div v-if="selectedContract" class="hl">
              <span>{{ PAGES.PAYMENTS.REMAINING_AMOUNT }}</span>
              <b data-testid="remaining-amount">{{ selectedContract.displayPaymentStatus === 'SETTLED' ? STATUS.PAYMENT.SETTLED : exactMoney(remainingAmount(selectedContract)) }}</b>
            </div>
            <div v-if="instalment" class="current" data-testid="current-instalment">
              <span>這次收：{{ instalment.label }}</span>
              <b>最多 {{ exactMoney(instalment.limit) }}</b>
            </div>
          </div>
        </section>

        <section class="form-section">
          <h2 class="form-section__title">{{ PAGES.PAYMENTS.AMOUNT_METHOD }}</h2>
          <p class="form-section__desc">輸入金額並選擇收款方式</p>

          <div class="amt" :class="{ refund: form.paymentType === 'REFUND' }">
            <span class="cur">NT$</span>
            <input
              v-model.number="form.amount"
              type="number"
              :class="{ 'input--invalid': errors.amount }"
              placeholder="0"
              min="0.01"
              step="0.01"
              aria-label="金額"
            >
          </div>
          <span v-if="errors.amount" class="field__error">{{ errors.amount }}</span>
          <div v-if="refundIsLate" class="field late">
            <label class="field__label req" for="pay-late-reason">例外退款原因</label>
            <p class="field__hint">可退費期限已於 {{ selectedContract?.endDate }} 屆滿，僅限停業、教練離職等可歸責場館的情況退款。</p>
            <textarea id="pay-late-reason" v-model="form.lateReason" class="textarea" :class="{ 'input--invalid': errors.lateReason }" rows="2" maxlength="200" />
            <span v-if="errors.lateReason" class="field__error">{{ errors.lateReason }}</span>
          </div>

          <div class="methods" role="radiogroup" aria-label="付款方式">
            <label
              v-for="method in paymentMethods"
              :key="method.value"
              class="method"
              :aria-checked="form.paymentMethod === method.value"
            >
              <input v-model="form.paymentMethod" type="radio" :value="method.value" class="sr-only">
              <span class="ic-tile">
                <svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path v-for="d in methodIconPaths[method.value] ?? methodIconPaths.CASH" :key="d" :d="d" />
                </svg>
              </span>
              {{ method.label }}
            </label>
          </div>
        </section>

        <section class="form-section">
          <h2 class="form-section__title">{{ PAGES.PAYMENTS.OTHER_INFO }}</h2>
          <p class="form-section__desc">收款日期、分店與備註</p>

          <div class="form-grid">
            <div class="field">
              <label class="field__label req" for="pay-date">{{ PAGES.PAYMENTS.PAYMENT_DATE }}</label>
              <input id="pay-date" v-model="form.paymentDate" type="date" class="input" :class="{ 'input--invalid': errors.paymentDate }">
              <span v-if="errors.paymentDate" class="field__error">{{ errors.paymentDate }}</span>
            </div>

            <div class="field">
              <label class="field__label req" for="pay-branch">{{ PAGES.PAYMENTS.PAYMENT_BRANCH }}</label>
              <select id="pay-branch" v-model="form.branchId" class="select" :class="{ 'input--invalid': errors.branchId }">
                <option value="">{{ PAGES.PAYMENTS.SELECT_BRANCH_PLACEHOLDER }}</option>
                <option v-for="branch in branches" :key="branch.id" :value="branch.id">{{ branch.name }}</option>
              </select>
              <span v-if="errors.branchId" class="field__error">{{ errors.branchId }}</span>
            </div>

            <div class="field full">
              <label class="field__label" for="pay-notes">{{ MESSAGES.FORM.NOTES }}</label>
              <textarea id="pay-notes" v-model="form.notes" class="textarea" rows="3" :placeholder="PAGES.CONTRACTS.NOTES_PLACEHOLDER" />
            </div>
          </div>
        </section>

        <div v-if="errors.submit" class="alert alert--error submit-error" role="alert">{{ errors.submit }}</div>

        <div class="form-actions">
          <button type="button" class="btn btn-tinted-gray" @click="router.back()">{{ MESSAGES.FORM.CANCEL }}</button>
          <button type="submit" class="btn" :class="form.paymentType === 'INCOME' ? 'btn-primary' : 'btn-warn'" :disabled="isSubmitting">
            {{ isSubmitting ? MESSAGES.ACTIONS.PROCESSING : (form.paymentType === 'INCOME' ? PAGES.PAYMENTS.CONFIRM_INCOME : PAGES.PAYMENTS.CONFIRM_REFUND) }}
          </button>
        </div>
      </form>
    </template>
  </div>
</template>

<style scoped>
.wrap { max-width: 820px; }
.loading-container { display: flex; flex-direction: column; align-items: center; gap: var(--space-md); padding: var(--space-3xl); }
.loading-spinner-large { width: 40px; height: 40px; border: 3px solid var(--color-divider); border-top-color: var(--color-accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.back { display: inline-flex; align-items: center; gap: 4px; margin-bottom: 8px; padding: 0; border: 0; background: transparent; color: var(--color-accent); font-size: 15px; font-weight: 500; cursor: pointer; }
.seg-type button { height: 36px; padding: 0 22px; font-size: 14px; }
.btn-warn { color: var(--color-warning-ink); background: var(--color-warning-light); }
.req::after { content: ' *'; color: var(--color-error-ink); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
.submit-error { margin: 0 var(--space-lg) var(--space-md); }
.rem { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 20px; }
.rem div { background: var(--color-bg-quaternary); border-radius: var(--radius-md); padding: 12px 16px; }
.rem span { display: block; font-size: 12px; font-weight: 600; color: var(--color-text-secondary); margin-bottom: 2px; }
.rem b { font-size: 17px; font-weight: 600; font-variant-numeric: tabular-nums; }
.rem .hl { background: var(--color-accent-light); }
.rem .hl b { color: var(--color-accent); font-size: 20px; }
.rem .current { grid-column: 1 / -1; }
.amt { display: flex; align-items: center; justify-content: center; gap: 10px; padding: 26px 0 22px; border-radius: var(--radius-lg); background: var(--color-bg-quaternary); margin-bottom: 16px; }
.amt .cur { padding-top: 10px; font-size: 22px; font-weight: 600; color: var(--color-text-secondary); }
.amt input { width: 240px; height: 72px; padding: 0; box-shadow: none; border-radius: 0; border: 0; background: transparent; font: 700 64px/1 var(--font-display); letter-spacing: -0.04em; font-variant-numeric: tabular-nums; color: var(--color-success-ink); text-align: left; outline: none; }
.amt.refund input { color: var(--color-warning-ink); }
.late { margin-bottom: 16px; }
.methods { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
.method { position: relative; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 16px 8px; border-radius: var(--radius-lg); background: var(--color-bg-tertiary); font: 500 14px var(--font-body); color: var(--color-text-primary); cursor: pointer; min-height: 84px; transition: background-color var(--duration-fast), box-shadow var(--duration-normal) var(--ease-out); }
.method:focus-within { box-shadow: var(--ring-focus); }
.method .ic-tile { background: var(--color-bg-primary); color: var(--color-text-secondary); }
.method[aria-checked='true'] { background: var(--color-accent-light); box-shadow: inset 0 0 0 2px var(--color-accent); color: var(--color-accent-ink); font-weight: 600; }
.method[aria-checked='true'] .ic-tile { background: var(--color-accent-fill); color: #fff; }
.ic-tile { width: 34px; height: 34px; border-radius: 11px; display: grid; place-items: center; flex-shrink: 0; }
@media (max-width: 640px) {
  .methods { grid-template-columns: repeat(2, 1fr); }
  .rem { grid-template-columns: 1fr; }
  .amt input { width: 200px; font-size: 44px; }
}
</style>
