<script lang="ts">
import { formatCurrency } from '@gym-nexus/shared/utils'
import { LABELS, STATUS } from '~/constants'
import type { LedgerDirection, LedgerRow } from '~/composables/useLedger'

const CATEGORIES: Record<LedgerDirection, (keyof typeof LABELS.LEDGER_CATEGORY)[]> = {
  INCOME: ['SINGLE_ENTRY', 'VENUE_RENTAL', 'OTHER_INCOME'],
  EXPENSE: ['MARKETING', 'SUPPLIES', 'UTILITIES', 'MAINTENANCE', 'OTHER_EXPENSE']
}
const label = (labels: Record<string, string>, value: string) => labels[value] ?? value
// The server keeps cents, so rounding here would show a total nobody recorded
const money = (value: number | string) => formatCurrency(value, { maximumFractionDigits: 2 })
const signed = (row: LedgerRow) => (row.direction === 'INCOME' ? '+' : '-') + money(row.amount)
const amountClass = (row: LedgerRow) => row.status !== 'CONFIRMED' ? 'muted' : row.direction === 'INCOME' ? 'income' : 'outgoing'
</script>

<script setup lang="ts">
/** 收支明細：合約收款與退款（唯讀），加上合約以外的收入與支出 */
import { useLedger, type LedgerFilters, type LedgerStatus, type LedgerSummary } from '~/composables/useLedger'
import { apiErrorMessage } from '~/utils/api-error'
import { exportList } from '~/utils/export-list'
import { todayTaipei } from '~/utils/resign-date'
import { compactQuery } from '~/utils/query'
import { MESSAGES, PAGINATION } from '~/constants'

definePageMeta({ middleware: 'auth' })

const api = useLedger()
const toast = useToast()
const { branches, fetchBranches } = useBranches()

const filters = reactive<Required<LedgerFilters>>({ branchId: '', from: '', to: '', direction: '', category: '', method: '', status: '' })
const page = ref(1)
const limit = PAGINATION.DEFAULT_PAGE_SIZE
const rows = ref<LedgerRow[]>([])
const total = ref(0)
const summary = ref<LedgerSummary | null>(null)
const loading = ref(true)
const loadError = ref('')

let request = 0
/** Filters and page of the rows on screen: a failed reload keeps them only when they are still asked for */
let shownKey = ''
async function load() {
  const current = ++request
  loading.value = true
  loadError.value = ''
  const key = JSON.stringify([filters, page.value])
  try {
    // The other filters narrow the list only: a net amount of "expenses" alone would mislead.
    const { branchId, from, to } = filters
    const [list, totals] = await Promise.all([api.list({ ...filters, page: page.value, limit }), api.summary({ branchId, from, to })])
    if (current !== request) return
    rows.value = list.rows
    total.value = list.total
    summary.value = totals
    shownKey = key
    // A dialog opened before this reload must act on what the server has now
    if (voiding.value) voiding.value = list.rows.find(row => row.id === voiding.value!.id) ?? voiding.value
  } catch (error) {
    if (current !== request) return
    if (key !== shownKey) {
      rows.value = []
      total.value = 0
      summary.value = null
    }
    loadError.value = apiErrorMessage(error, '收支明細載入失敗')
  } finally {
    if (current === request) loading.value = false
  }
}
watch(filters, () => {
  if (page.value === 1) load()
  else page.value = 1
})
watch(page, load)
onMounted(() => {
  load()
  fetchBranches()
})

const exporting = ref(false)
const exportBaseUrl = useRuntimeConfig().public.apiBaseUrl || 'http://localhost:8056'
async function exportFile() {
  exporting.value = true
  try {
    await exportList(exportBaseUrl, 'ledger', compactQuery({ ...filters }) as Record<string, string>)
  } catch (error) {
    toast.error(error instanceof Error && error.message === 'HTTP 413' ? '資料太多，請縮小篩選範圍後再匯出' : '匯出失敗')
  } finally {
    exporting.value = false
  }
}

const saving = ref(false)
const dialogError = ref('')
/** Runs one write; on failure returns false and leaves the reason in `dialogError`. */
async function write(action: () => Promise<unknown>, done: string) {
  if (saving.value) return false
  saving.value = true
  dialogError.value = ''
  try {
    await action()
    toast.success(done)
    void load()
    return true
  } catch (error) {
    dialogError.value = apiErrorMessage(error, '儲存失敗，請再試一次')
    if (isStale(error)) void load()
    return false
  } finally {
    saving.value = false
  }
}

/** The server refused because the row on screen is out of date */
const isStale = (error: unknown) => [404, 409].includes((error as { status?: number }).status ?? 0)
/** Shows a confirmed or voided row at once; the reload that follows brings the rest */
function mark(id: string, changes: Partial<LedgerRow>) {
  const row = rows.value.find(row => row.id === id)
  if (row) Object.assign(row, changes)
}

const formOpen = ref(false)
const editingId = ref('')
const blank = () => ({
  direction: 'EXPENSE' as LedgerDirection, category: '', branchId: filters.branchId || (branches.value.length === 1 ? branches.value[0]!.id : ''),
  amount: '' as number | '', entryDate: todayTaipei(), paymentMethod: 'CASH', description: '', status: 'CONFIRMED' as 'PENDING' | 'CONFIRMED'
})
const form = ref(blank())

function openForm(row?: LedgerRow) {
  editingId.value = row?.id ?? ''
  form.value = row
    ? { direction: row.direction as LedgerDirection, category: row.category, branchId: row.branchId, amount: Number(row.amount), entryDate: row.entryDate,
        paymentMethod: row.paymentMethod, description: row.description ?? '', status: 'PENDING' }
    : blank()
  dialogError.value = ''
  formOpen.value = true
}

async function submitForm() {
  const { branchId, status, amount, description, ...rest } = form.value
  const entry = { ...rest, amount: Number(amount), description: description.trim() }
  if (!entry.description) {
    dialogError.value = '請填寫說明'
    return
  }
  const id = editingId.value
  if (await write(() => id ? api.update(id, entry) : api.create({ ...entry, branchId, status }), id ? '已更新' : '已新增')) formOpen.value = false
}

// Confirming locks its own row only, so staff can work down the queue
const confirming = reactive(new Set<string>())
async function confirmEntry(row: LedgerRow) {
  if (confirming.has(row.id)) return
  confirming.add(row.id)
  try {
    await api.confirmEntry(row)
    mark(row.id, { status: 'CONFIRMED' })
    toast.success('已確認')
    void load()
  } catch (error) {
    toast.error(apiErrorMessage(error, '儲存失敗，請再試一次'))
    if (isStale(error)) void load()
  } finally {
    confirming.delete(row.id)
  }
}

const voiding = ref<LedgerRow | null>(null)
const voidReason = ref('')
function openVoid(row: LedgerRow) {
  voiding.value = row
  voidReason.value = dialogError.value = ''
}
async function submitVoid() {
  const row = voiding.value
  const reason = voidReason.value.trim()
  if (!row || !reason) return
  const send = async () => {
    await api.voidEntry(row.id, reason, row.status as LedgerStatus)
    mark(row.id, { status: 'VOIDED', voidReason: reason })
  }
  if (await write(send, '已作廢')) voiding.value = null
}
</script>

<template>
  <div class="page">
    <PageHeader title="收支明細" description="合約收款與退款，加上合約以外的收入與支出" action-label="新增收支" action-icon="plus" @action="openForm()" />

    <template v-if="summary">
      <div class="bento totals">
        <section class="card--ink total span-3">
          <span class="stat__label">淨額</span>
          <strong class="stat__value" data-testid="ledger-net">{{ money(summary.net) }}</strong>
          <span class="caption">收入減退款與支出</span>
        </section>
        <section class="card total span-3">
          <span class="stat__label">收入</span>
          <strong class="stat__value income" data-testid="ledger-income">{{ money(summary.contractIncome + summary.otherIncome) }}</strong>
          <span class="caption">合約 {{ money(summary.contractIncome) }}・其他 {{ money(summary.otherIncome) }}</span>
        </section>
        <section class="card total span-3">
          <span class="stat__label">退款</span>
          <strong class="stat__value outgoing" data-testid="ledger-refund">{{ money(summary.contractRefund) }}</strong>
          <span class="caption">合約退款</span>
        </section>
        <section class="card total span-3">
          <span class="stat__label">支出</span>
          <strong class="stat__value outgoing" data-testid="ledger-expense">{{ money(summary.expense) }}</strong>
          <span class="caption">合約以外的支出</span>
        </section>
      </div>
      <p class="footnote pending" data-testid="ledger-pending">
        待確認：收入 {{ money(summary.pendingIncome) }}、支出 {{ money(summary.pendingExpense) }}（未計入上方金額）
      </p>
    </template>

    <section class="card filters" aria-label="篩選">
      <select v-model="filters.branchId" class="select" aria-label="分店">
        <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
        <option v-for="branch in branches" :key="branch.id" :value="branch.id">{{ branch.name }}</option>
      </select>
      <input v-model="filters.from" type="date" class="input" aria-label="起始日期">
      <input v-model="filters.to" type="date" class="input" aria-label="結束日期">
      <select v-model="filters.direction" class="select" aria-label="收支方向">
        <option value="">全部收支</option>
        <option v-for="(text, value) in LABELS.LEDGER_DIRECTION" :key="value" :value="value">{{ text }}</option>
      </select>
      <select v-model="filters.category" class="select" aria-label="分類">
        <option value="">全部分類</option>
        <option v-for="(text, value) in LABELS.LEDGER_CATEGORY" :key="value" :value="value">{{ text }}</option>
      </select>
      <select v-model="filters.method" class="select" aria-label="付款方式">
        <option value="">全部付款方式</option>
        <option v-for="(text, value) in LABELS.PAYMENT_METHOD" :key="value" :value="value">{{ text }}</option>
      </select>
      <select v-model="filters.status" class="select" aria-label="狀態">
        <option value="">全部狀態</option>
        <option v-for="(text, value) in STATUS.LEDGER" :key="value" :value="value">{{ text }}</option>
      </select>
      <button type="button" class="btn btn-tinted-gray" data-testid="export-ledger" :disabled="exporting" @click="exportFile">匯出</button>
    </section>

    <div v-if="loadError" class="alert alert--error" role="alert">
      <span>{{ loadError }}</span>
      <button type="button" class="btn btn-secondary btn-small" @click="load">重試</button>
    </div>
    <LoadingState v-if="loading && !rows.length" :message="MESSAGES.ACTIONS.LOADING" />
    <div v-else-if="!loadError && !rows.length" class="card">
      <EmptyState title="沒有符合的收支" description="調整篩選條件，或新增一筆合約以外的收支" icon="dollar" />
    </div>
    <ul v-else-if="rows.length" class="card card--flush entries" :class="{ 'is-refreshing': loading }" :aria-busy="loading">
      <li v-for="row in rows" :key="row.id" :data-row="row.id">
        <div class="entry__main">
          <p class="entry__title">
            <b>{{ label(LABELS.LEDGER_CATEGORY, row.category) }}</b>
            <AppBadge v-if="row.status !== 'CONFIRMED'" :label="label(STATUS.LEDGER, row.status)" :variant="row.status === 'PENDING' ? 'warning' : 'default'" />
          </p>
          <p v-if="row.contractId" class="entry__text">
            <NuxtLink :to="`/contracts/${row.contractId}`">{{ row.contractNo || '查看合約' }}</NuxtLink>
            <template v-if="row.memberName">・{{ row.memberName }}</template>
          </p>
          <p v-if="row.description" class="entry__text">{{ row.description }}</p>
          <p v-if="row.voidReason" class="entry__text">作廢原因：{{ row.voidReason }}</p>
          <p class="caption">{{ row.entryDate }}・{{ row.branchName }}・{{ label(LABELS.PAYMENT_METHOD, row.paymentMethod) }}</p>
        </div>
        <strong class="entry__amount" :class="amountClass(row)">{{ signed(row) }}</strong>
        <div v-if="row.source === 'LEDGER' && row.status !== 'VOIDED'" class="entry__actions">
          <template v-if="row.status === 'PENDING'">
            <button type="button" class="btn btn-secondary" :disabled="confirming.has(row.id)" @click="confirmEntry(row)">{{ confirming.has(row.id) ? MESSAGES.ACTIONS.PROCESSING : '確認' }}</button>
            <button type="button" class="btn btn-tinted-gray" :disabled="confirming.has(row.id)" @click="openForm(row)">編輯</button>
          </template>
          <button type="button" class="btn btn-danger" :disabled="confirming.has(row.id)" @click="openVoid(row)">作廢</button>
        </div>
      </li>
    </ul>

    <DataPagination v-if="total > limit" v-model="page" :total-pages="Math.ceil(total / limit)" :total="total" />

    <AppModal v-model="formOpen" :title="editingId ? '編輯待確認收支' : '新增收支'" :dismissible="!saving">
      <form id="ledger-form" class="form-grid" @submit.prevent="submitForm">
        <label class="field"><span class="field__label">收支方向</span>
          <select v-model="form.direction" name="direction" class="select" required @change="form.category = ''">
            <option value="EXPENSE">支出</option>
            <option value="INCOME">收入</option>
          </select>
        </label>
        <label class="field"><span class="field__label">分類</span>
          <select v-model="form.category" name="category" class="select" required>
            <option value="" disabled>請選擇分類</option>
            <option v-for="value in CATEGORIES[form.direction]" :key="value" :value="value">{{ LABELS.LEDGER_CATEGORY[value] }}</option>
          </select>
        </label>
        <label v-if="!editingId" class="field full"><span class="field__label">分店</span>
          <select v-model="form.branchId" name="branchId" class="select" required>
            <option value="" disabled>請選擇分店</option>
            <option v-for="branch in branches" :key="branch.id" :value="branch.id">{{ branch.name }}</option>
          </select>
        </label>
        <label class="field"><span class="field__label">金額</span>
          <input v-model="form.amount" name="amount" type="number" inputmode="decimal" min="0.01" max="99999999.99" step="0.01" class="input" required>
        </label>
        <label class="field"><span class="field__label">日期</span>
          <input v-model="form.entryDate" name="entryDate" type="date" class="input" :max="form.status === 'CONFIRMED' ? todayTaipei() : undefined" required>
        </label>
        <label class="field"><span class="field__label">付款方式</span>
          <select v-model="form.paymentMethod" name="paymentMethod" class="select" required>
            <option v-for="(text, value) in LABELS.PAYMENT_METHOD" :key="value" :value="value">{{ text }}</option>
          </select>
        </label>
        <label v-if="!editingId" class="field"><span class="field__label">狀態</span>
          <select v-model="form.status" name="status" class="select">
            <option value="CONFIRMED">已確認</option>
            <option value="PENDING">待確認（不計入合計）</option>
          </select>
        </label>
        <label class="field full"><span class="field__label">說明</span>
          <textarea v-model="form.description" name="description" class="textarea" rows="2" maxlength="500" required />
        </label>
      </form>
      <template #footer>
        <p v-if="dialogError" class="dialog-error" role="alert">{{ dialogError }}</p>
        <button type="button" class="btn btn-tinted-gray" :disabled="saving" @click="formOpen = false">取消</button>
        <button type="submit" form="ledger-form" class="btn btn-primary" :disabled="saving">{{ saving ? '儲存中…' : '儲存' }}</button>
      </template>
    </AppModal>

    <AppModal :model-value="!!voiding" title="作廢收支" max-width="sm" :dismissible="!saving" @update:model-value="voiding = null">
      <form v-if="voiding" id="ledger-void" @submit.prevent="submitVoid">
        <p class="void-target">{{ label(LABELS.LEDGER_CATEGORY, voiding.category) }} {{ money(voiding.amount) }}・{{ voiding.entryDate }}</p>
        <label class="field"><span class="field__label">作廢原因</span>
          <textarea v-model="voidReason" class="textarea" rows="3" maxlength="500" required />
        </label>
      </form>
      <template #footer>
        <p v-if="dialogError" class="dialog-error" role="alert">{{ dialogError }}</p>
        <button type="button" class="btn btn-tinted-gray" :disabled="saving" @click="voiding = null">取消</button>
        <button type="submit" form="ledger-void" class="btn btn-solid-danger" :disabled="saving || !voidReason.trim()">{{ saving ? '處理中…' : '作廢' }}</button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.total { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 20px; }
.total .stat__value { font-size: clamp(20px, 2.2vw, 30px); overflow-wrap: anywhere; }
.pending { margin: 12px 4px var(--space-md); }
.income { color: var(--color-success-ink); }
.outgoing { color: var(--color-warning-ink); }
.muted { color: var(--color-text-secondary); }
.filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; padding: 16px; margin-bottom: var(--space-md); }
.filters > * { min-width: 0; }
.alert { align-items: center; justify-content: space-between; }
.entries { list-style: none; margin: 0; }
.entries li { display: flex; align-items: center; gap: 16px; padding: 14px 20px; }
.entries li + li { border-top: 1px solid var(--color-divider); }
.entry__main p { margin: 0; }
.entry__main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; overflow-wrap: anywhere; }
.entry__title { display: flex; align-items: center; gap: 8px; }
.entry__text { font-size: var(--fs-footnote); }
.entry__text a { color: var(--color-accent-ink); }
.entry__amount { font-size: 16px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.entry__actions { display: flex; gap: 8px; }
.textarea { height: auto; resize: vertical; }
.void-target { margin-bottom: 16px; }
.dialog-error { flex: 1; align-self: center; color: var(--color-error-ink); font-size: var(--fs-footnote); }

@media (max-width: 1024px) {
  .totals > * { grid-column: span 6; }
}
@media (max-width: 640px) {
  .total { padding: 14px; }
  .totals > :nth-child(-n + 2) { grid-column: 1 / -1; }
  .filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .filters > :is(:first-child, :last-child) { grid-column: 1 / -1; } /* keeps the two dates side by side */
  .entries li { flex-wrap: wrap; align-items: flex-start; gap: 8px 12px; padding: 14px 16px; }
  .entry__actions { width: 100%; justify-content: flex-end; }
}
</style>
