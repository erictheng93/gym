<script setup lang="ts">
/**
 * 薪資明細頁面
 */
import { usePayroll, useHrAccess } from '~/composables/hr'
import { PAGES } from '~/constants'
import { apiErrorMessage } from '~/utils/api-error'

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const toast = useToast()
const { confirm } = useConfirm()

const recordId = computed(() => route.params.recordId as string)

const {
  currentSalaryRecord,
  isLoading,
  fetchSalaryRecord,
  updateSalaryRecord,
  approveSalary,
  markAsPaid,
  getStatusLabel,
  getStatusVariant,
  formatCurrency
} = usePayroll()
const { canViewPayroll, canWritePayroll, canPay } = useHrAccess()
const { user } = useAuth()

// currentSalaryRecord outlives the page: never show the previous person's slip
if (currentSalaryRecord.value?.id !== recordId.value) currentSalaryRecord.value = null

// The write in flight; all the slip's actions wait for it
const busy = ref<'' | 'save' | 'approve' | 'pay'>('')

const canAdjust = computed(() => canWritePayroll.value && ['admin', 'manager'].includes(user.value?.role ?? '')
  && currentSalaryRecord.value?.status === 'PENDING'
  && currentSalaryRecord.value.employee_id !== user.value?.employeeId)

const canApprove = computed(() => canWritePayroll.value && currentSalaryRecord.value?.status === 'PENDING'
  && (user.value?.role === 'manager' || currentSalaryRecord.value.employee_id !== user.value?.employeeId))

const leaveLabels: Record<string, string> = PAGES.HR.LEAVES
const leaveSummary = computed(() => Object.entries(currentSalaryRecord.value?.leave_days ?? {})
  .map(([type, days]) => `${leaveLabels[type.toUpperCase()] ?? type} ${days} 天`).join('、') || '無')

// list rows nest job title / branch under employee, the detail endpoint returns plain strings
const jobTitleName = computed(() => {
  const r = currentSalaryRecord.value
  const jt = r?.employee?.job_title
  return (typeof jt === 'string' ? jt : jt?.name) || r?.job_title || ''
})
const branchName = computed(() => currentSalaryRecord.value?.branch_name || currentSalaryRecord.value?.employee?.branch?.name || '')

// contract §6: previous-month fields may be absent while the backend lags
const diffLabel = computed(() => {
  const d = currentSalaryRecord.value?.net_salary_diff
  if (d == null || !currentSalaryRecord.value?.previous_period) return ''
  return `較上月 ${d >= 0 ? '+' : '-'}${formatCurrency(Math.abs(d))}`
})

const isEditing = ref(false)
const editForm = ref({
  overtime_pay: 0,
  commission: 0,
  bonus: 0,
  deductions: 0,
  notes: ''
})

// Load data
const syncEditForm = () => {
  if (currentSalaryRecord.value) {
    editForm.value = {
      overtime_pay: currentSalaryRecord.value.overtime_pay || 0,
      commission: currentSalaryRecord.value.commission || 0,
      bonus: currentSalaryRecord.value.bonus || 0,
      deductions: currentSalaryRecord.value.deductions || 0,
      notes: currentSalaryRecord.value.notes || ''
    }
  }
}

onMounted(async () => {
  if (!canViewPayroll.value) return
  await fetchSalaryRecord(recordId.value)
  syncEditForm()
})


// Calculate net salary preview
const netSalaryPreview = computed(() => {
  if (!currentSalaryRecord.value) return 0
  const base = currentSalaryRecord.value.base_salary || 0
  const overtime = Number(editForm.value.overtime_pay) || 0
  const commission = Number(editForm.value.commission) || 0
  const bonus = Number(editForm.value.bonus) || 0
  const deductions = Number(editForm.value.deductions) || 0
  return Math.round((base + overtime + commission + bonus - deductions) * 100) / 100
})

const incomeSubtotal = computed(() => {
  const r = currentSalaryRecord.value
  if (!r) return 0
  if (isEditing.value) return netSalaryPreview.value + (Number(editForm.value.deductions) || 0)
  return (r.base_salary || 0) + (r.overtime_pay || 0) + (r.commission || 0) + (r.bonus || 0)
})
const displayNet = computed(() => isEditing.value ? netSalaryPreview.value : currentSalaryRecord.value?.net_salary || 0)

const FLOW = ['薪資已建立', '待審核', '已核准', '已發放']
const flowStage = computed(() => ({ PENDING: 1, APPROVED: 2, PAID: 4 })[currentSalaryRecord.value?.status ?? 'PENDING'])

// Save edits
const saveEdits = async () => {
  if (busy.value) return
  busy.value = 'save'
  try {
    // Send only what was changed: a sent commission or bonus counts as set by hand and survives recalculation
    const record = currentSalaryRecord.value
    const changes = Object.fromEntries(Object.entries(editForm.value).filter(([key, value]) =>
      key === 'notes' ? value !== (record?.notes || '') : Number(value) !== (Number(record?.[key as keyof typeof editForm.value]) || 0)))
    await updateSalaryRecord(recordId.value, changes)
    toast.success('薪資明細已更新')
    // the server works out the new amounts, so keep the form until they arrive
    await fetchSalaryRecord(recordId.value)
    isEditing.value = false
    syncEditForm()
  } catch (error) {
    toast.error(apiErrorMessage(error, '更新失敗'))
  } finally {
    busy.value = ''
  }
}

// The status changes only after the server confirms; the rest of the slip reloads behind it
const changeStatus = async (action: 'approve' | 'pay', options: Parameters<typeof confirm>[0], write: (id: string) => Promise<void>,
  status: 'APPROVED' | 'PAID', done: string, failed: string) => {
  if (busy.value) return
  const confirmed = await confirm(options)
  if (!confirmed || busy.value) return

  const id = recordId.value
  busy.value = action
  try {
    await write(id)
    if (currentSalaryRecord.value?.id === id) currentSalaryRecord.value.status = status
    isEditing.value = false
    toast.success(done)
    void fetchSalaryRecord(id)
  } catch (error) {
    toast.error(apiErrorMessage(error, failed))
  } finally {
    busy.value = ''
  }
}

// Approve salary
const handleApprove = () => changeStatus('approve', {
  title: '核准薪資',
  message: '確定要核准此薪資紀錄嗎？',
  confirmText: '確定核准',
  confirmVariant: 'primary'
}, approveSalary, 'APPROVED', '薪資已核准', '核准失敗')

// Mark as paid
const handlePaid = () => changeStatus('pay', {
  title: '標記已發放',
  message: '確定要將此薪資標記為已發放嗎？',
  confirmText: '確定',
  confirmVariant: 'primary'
}, markAsPaid, 'PAID', '已標記為已發放', '操作失敗')
</script>

<template>
  <PageContainer class="page">
    <PageHeader
      :title="canViewPayroll && currentSalaryRecord?.employee?.full_name ? `${currentSalaryRecord.employee.full_name} - ${currentSalaryRecord.period}` : '薪資明細'"
      description="薪資明細與調整"
      back-to="/hr/payroll"
      back-label="薪資管理"
    >
      <template v-if="canViewPayroll" #actions>
        <template v-if="currentSalaryRecord?.status === 'PENDING'">
          <button v-if="canAdjust" class="btn btn-tinted-gray" :disabled="!!busy || isLoading" @click="isEditing = !isEditing">
            {{ isEditing ? '取消' : '調整' }}
          </button>
          <button v-if="canApprove" class="btn btn-primary" :disabled="!!busy" @click="handleApprove">
            {{ busy === 'approve' ? '核准中…' : '核准' }}
          </button>
        </template>
        <template v-else-if="canPay && currentSalaryRecord?.status === 'APPROVED'">
          <button class="btn btn-primary" :disabled="!!busy" @click="handlePaid">
            {{ busy === 'pay' ? '處理中…' : '標記已發放' }}
          </button>
        </template>
      </template>
    </PageHeader>

    <EmptyState
      v-if="!canViewPayroll"
      title="無權限"
      description="薪資資料僅限管理員、店長與人資檢視"
      icon="alert-circle"
      action-label="返回列表"
      action-to="/hr/payroll"
    />

    <LoadingState v-else-if="isLoading && !currentSalaryRecord" />

    <div v-else-if="currentSalaryRecord" class="slipwrap">
      <div class="stack">
        <article class="card slip rise" aria-label="薪資單">
          <div class="slip__head">
            <span class="avatar avatar--lavender">{{ (currentSalaryRecord.employee?.full_name || '?').charAt(0) }}</span>
            <div>
              <h2>{{ currentSalaryRecord.employee?.full_name }}</h2>
              <span class="caption num">{{ currentSalaryRecord.employee?.employee_code }}</span>
            </div>
            <AppBadge
              :label="getStatusLabel(currentSalaryRecord.status)"
              :variant="getStatusVariant(currentSalaryRecord.status)"
            />
            <div class="slip__meta">
              <small>薪資期間</small>
              <b>{{ currentSalaryRecord.period }}</b>
            </div>
          </div>
          <dl class="slip__info">
            <div v-if="jobTitleName">
              <dt>職稱</dt><dd>{{ jobTitleName }}</dd>
            </div>
            <div v-if="branchName">
              <dt>分店</dt><dd>{{ branchName }}</dd>
            </div>
            <div>
              <dt>員工編號</dt><dd class="num">{{ currentSalaryRecord.employee?.employee_code }}</dd>
            </div>
            <div><dt>出勤天數</dt><dd>{{ currentSalaryRecord.work_days || 0 }} 天</dd></div>
            <div><dt>各假別天數</dt><dd>{{ leaveSummary }}</dd></div>
          </dl>
          <div class="slip__tear" />

          <div class="slip__sec">
            <div class="slip__label"><span>收入</span><span>金額</span></div>
            <div class="slip__row">
              <span>底薪</span>
              <span class="amt">{{ formatCurrency(currentSalaryRecord.base_salary || 0) }}</span>
            </div>
            <div class="slip__row">
              <span>加班費<small>加班 {{ currentSalaryRecord.overtime_hours || 0 }} 小時</small></span>
              <FormInput v-if="isEditing" v-model="editForm.overtime_pay" aria-label="核算後的加班費" type="number" :min="0" :step="0.01" class="inline-input" />
              <span v-else class="amt">{{ formatCurrency(currentSalaryRecord.overtime_pay || 0) }}</span>
            </div>
            <div class="slip__row">
              <span>抽成
                <small v-if="currentSalaryRecord.calculated_commission != null">試算 {{ formatCurrency(currentSalaryRecord.calculated_commission) }}</small>
                <small v-if="currentSalaryRecord.commission_carry">下月待扣 {{ formatCurrency(currentSalaryRecord.commission_carry) }}</small>
              </span>
              <FormInput v-if="isEditing" v-model="editForm.commission" aria-label="抽成" type="number" :min="0" :step="0.01" class="inline-input" />
              <span v-else class="amt">{{ formatCurrency(currentSalaryRecord.commission || 0) }}</span>
            </div>
            <div class="slip__row">
              <span>獎金
                <small v-if="currentSalaryRecord.calculated_bonus != null">試算 {{ formatCurrency(currentSalaryRecord.calculated_bonus) }}</small>
              </span>
              <FormInput v-if="isEditing" v-model="editForm.bonus" aria-label="獎金" type="number" :min="0" :step="0.01" class="inline-input" />
              <span v-else class="amt">{{ formatCurrency(currentSalaryRecord.bonus || 0) }}</span>
            </div>
            <div class="slip__sub"><span>收入小計</span><span class="amt">{{ formatCurrency(incomeSubtotal) }}</span></div>
          </div>

          <div class="slip__sec slip__sec--tight">
            <div class="slip__label"><span>扣款</span><span /></div>
            <div class="slip__row">
              <span>扣款項目</span>
              <FormInput v-if="isEditing" v-model="editForm.deductions" aria-label="扣款" type="number" :min="0" :step="0.01" class="inline-input" />
              <span v-else class="amt neg">-{{ formatCurrency(currentSalaryRecord.deductions || 0) }}</span>
            </div>
          </div>
          <div class="slip__tear slip__tear--gap" />
          <div class="slip__total">
            <b>實發金額</b>
            <span class="amt">{{ formatCurrency(displayNet) }}</span>
          </div>
        </article>

        <section class="card card-pad rise">
          <div class="card__header"><h2 class="card__title">備註</h2></div>
          <FormTextarea v-if="isEditing" v-model="editForm.notes" :rows="3" placeholder="輸入備註..." />
          <p v-else-if="currentSalaryRecord.notes" class="notes-text">{{ currentSalaryRecord.notes }}</p>
          <p v-else class="text-secondary notes-empty">無備註</p>
        </section>

        <div v-if="isEditing" class="edit-actions">
          <button class="btn btn-tinted-gray" :disabled="!!busy" @click="isEditing = false">取消</button>
          <button class="btn btn-primary" :disabled="!!busy" @click="saveEdits">{{ busy === 'save' ? '儲存中…' : '儲存變更' }}</button>
        </div>
      </div>

      <aside class="stack">
        <section class="card--ink rise">
          <span class="eyebrow">實發金額</span>
          <div class="ink-num">
            <span class="display-number"><small class="cur">NT$</small>{{ Math.round(displayNet).toLocaleString('zh-TW') }}</span>
          </div>
          <span v-if="isEditing" class="caption">預覽金額</span>
          <span v-else-if="diffLabel" class="caption">{{ diffLabel }}</span>
          <ol class="flow" aria-label="審核進度">
            <li
              v-for="(label, i) in FLOW"
              :key="label"
              :class="{ 'is-done': i < flowStage, 'is-now': i === flowStage }"
            >
              <i>
                <svg v-if="i < flowStage" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg>
                <template v-else>{{ i + 1 }}</template>
              </i>{{ label }}
            </li>
          </ol>
          <div v-if="canApprove" class="rcard-actions">
            <button class="btn btn-primary" :disabled="!!busy" @click="handleApprove">{{ busy === 'approve' ? '核准中…' : '核准' }}</button>
          </div>
        </section>
      </aside>
    </div>

    <EmptyState
      v-else
      title="找不到薪資紀錄"
      description="此薪資紀錄不存在或已被刪除"
      icon="dollar-sign"
      action-label="返回列表"
      action-to="/hr/payroll"
    />
  </PageContainer>
</template>

<style scoped>
.slipwrap { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: var(--card-gap); align-items: start; }
.stack { display: flex; flex-direction: column; gap: var(--card-gap); }
.slip { padding: 0; overflow: hidden; border-radius: var(--radius-2xl); }
.slip__head { display: flex; align-items: center; gap: 16px; padding: 26px 32px; background: var(--color-bg-quaternary); }
.slip__head .avatar { width: 52px; height: 52px; font-size: 20px; }
.slip__head h2 { font-size: var(--fs-title-2); margin: 0; }
.slip__meta { margin-left: auto; text-align: right; }
.slip__meta small { display: block; font-size: 12px; color: var(--color-text-secondary); }
.slip__meta b { font-size: var(--fs-body); font-variant-numeric: tabular-nums; }
.slip__info { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; padding: 18px 32px; margin: 0; }
.slip__info dt { color: var(--color-text-secondary); font-size: 12px; }
.slip__info dd { margin: 2px 0 0; font-weight: 600; font-size: 14px; }
.slip__tear { position: relative; height: 0; margin: 0 22px; border-top: 2px dashed var(--color-divider); }
.slip__tear--gap { margin-top: 6px; }
.slip__tear::before, .slip__tear::after { content: ''; position: absolute; top: -12px; width: 22px; height: 22px; border-radius: 50%; background: var(--color-bg-secondary); }
.slip__tear::before { left: -33px; }
.slip__tear::after { right: -33px; }
.slip__sec { padding: 22px 32px 10px; }
.slip__sec--tight { padding-top: 6px; }
.slip__label { display: flex; justify-content: space-between; align-items: baseline; font-size: 12px; font-weight: 600; letter-spacing: 0.06em; color: var(--color-text-secondary); margin-bottom: 6px; }
.slip__row { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 12px 0; font-size: var(--fs-body); font-variant-numeric: tabular-nums; }
.slip__row + .slip__row { border-top: 1px solid var(--color-divider); }
.slip__row small { color: var(--color-text-secondary); font-size: 13px; margin-left: 6px; }
.amt { font-variant-numeric: tabular-nums; white-space: nowrap; font-weight: 600; min-width: 120px; text-align: right; font-size: 16px; }
.amt.neg { color: var(--color-error-ink); }
.slip__sub { display: flex; justify-content: space-between; padding: 12px 0 14px; font-size: var(--fs-callout); font-weight: 600; color: var(--color-text-secondary); border-top: 1px solid var(--color-divider); }
.slip__sub .amt { color: var(--color-text-primary); }
.slip__total { display: flex; justify-content: space-between; align-items: baseline; padding: 24px 32px; background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.slip__total b { font-size: var(--fs-title-3); }
.slip__total .amt { font-size: 34px; font-weight: 700; letter-spacing: -0.03em; color: var(--pastel-mint-ink); }
.inline-input { width: 120px; }
.notes-text { margin: 0; line-height: 1.6; white-space: pre-wrap; }
.notes-empty { margin: 0; }
.edit-actions { display: flex; justify-content: flex-end; gap: var(--space-md); }
.ink-num { margin: 12px 0 4px; }
.ink-num .display-number { font-size: 52px; }
.flow { list-style: none; margin: 22px 0 0; padding: 0; display: flex; flex-direction: column; }
.flow li { display: flex; align-items: center; gap: 12px; position: relative; padding: 8px 0; font-size: 14px; color: rgba(245, 245, 247, 0.66); }
.flow li i { width: 22px; height: 22px; border-radius: 50%; background: rgba(255, 255, 255, 0.12); display: grid; place-items: center; flex-shrink: 0; font-style: normal; font-size: 11px; font-weight: 700; }
.flow li + li::before { content: ''; position: absolute; left: 10px; top: -14px; width: 2px; height: 22px; background: rgba(255, 255, 255, 0.14); }
.flow li.is-done, .flow li.is-now { color: #f5f5f7; }
.flow li.is-done i { background: #30d158; color: #06260f; }
.flow li.is-now { font-weight: 600; }
.flow li.is-now i { background: #0a84ff; color: #fff; box-shadow: 0 0 0 4px rgba(10, 132, 255, 0.28); }
.rcard-actions { display: flex; gap: 8px; margin-top: 20px; }
.rcard-actions .btn { flex: 1; }

@media (max-width: 900px) {
  .slipwrap { grid-template-columns: 1fr; }
  .slip__info { grid-template-columns: 1fr; }
  .slip__head { flex-wrap: wrap; padding: 20px; }
  .slip__sec, .slip__total { padding-left: 20px; padding-right: 20px; }
}
</style>
