<script lang="ts">
import { formatCurrency } from '@gym-nexus/shared/utils'
import type { ReceivableState } from '~/composables/useReceivables'

// The server keeps cents, so rounding here would show a balance nobody owes
const money = (value: number | string) => formatCurrency(value, { maximumFractionDigits: 2 })
const cents = (value: number | string) => Math.round(Number(value) * 100)

/** Same day `count` months later, or that month's last day */
function addMonths(date: string, count: number) {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  const last = new Date(Date.UTC(year, month + count, 0)).getUTCDate()
  return new Date(Date.UTC(year, month - 1 + count, Math.min(day, last))).toISOString().slice(0, 10)
}

/** Counts from the last date that breaks the monthly pattern, so a short month does not pull later dates forward */
function nextDueDate(dates: string[]) {
  let start = 0
  dates.forEach((date, index) => {
    if (date && (!dates[start] || date !== addMonths(dates[start]!, index - start))) start = index
  })
  return dates[start] ? addMonths(dates[start]!, dates.length - start) : addMonths(todayTaipei(), 1)
}

function badge(row: ReceivableState): { label: string; variant: 'default' | 'error' | 'success' | 'warning' } | null {
  if (!cents(row.outstanding)) return cents(row.writtenOff) ? { label: '已沖銷', variant: 'default' } : { label: '已收清', variant: 'success' }
  if (row.overdue) return { label: '逾期', variant: 'error' }
  return cents(row.paid) ? { label: '部分已收', variant: 'warning' } : null
}
</script>

<script setup lang="ts">
import { isScheduled, totalOutstanding, useReceivables } from '~/composables/useReceivables'
import { apiErrorMessage } from '~/utils/api-error'
import { todayTaipei } from '~/utils/resign-date'

const props = defineProps<{
  contractId: string
  status: string
  /** Everything received so far, refunds not subtracted; the server compares it before scheduling */
  paidAmount: number
  canManage: boolean
  states: ReceivableState[]
}>()
const emit = defineEmits<{ changed: [] }>()

const api = useReceivables()
const toast = useToast()

const scheduled = computed(() => isScheduled(props.states))
const outstanding = computed(() => totalOutstanding(props.states))
// A schedule is fixed as a whole once money was collected against it or written off
const canSchedule = computed(() => props.canManage && props.status === 'ACTIVE'
  && !props.states.some(row => row.id && (cents(row.paid) || cents(row.writtenOff))))
// The unscheduled balance, when there is one, comes first and is not an instalment
const instalmentNo = (index: number) => index + (props.states[0]?.id ? 1 : 0)

const saving = ref(false)
const dialogError = ref('')
async function write(action: () => Promise<unknown>, done: string) {
  if (saving.value) return false
  saving.value = true
  dialogError.value = ''
  try {
    await action()
    toast.success(done)
    emit('changed')
    return true
  } catch (error) {
    dialogError.value = apiErrorMessage(error, '儲存失敗，請再試一次')
    return false
  } finally {
    saving.value = false
  }
}

const scheduleOpen = ref(false)
const items = ref<{ dueDate: string; amount: number | '' }[]>([])
const left = computed(() => (cents(outstanding.value) - items.value.reduce((sum, item) => sum + cents(item.amount), 0)) / 100)

function openSchedule() {
  const current = props.states.filter(row => row.id)
  items.value = current.length && props.states[0]?.id
    ? current.map(row => ({ dueDate: row.dueDate!, amount: Number(row.amount) }))
    : [{ dueDate: todayTaipei(), amount: outstanding.value }]
  dialogError.value = ''
  scheduleOpen.value = true
}
function addItem() {
  items.value.push({ dueDate: nextDueDate(items.value.map(item => item.dueDate)), amount: Math.max(left.value, 0) || '' })
}
async function submitSchedule() {
  if (left.value) return
  const body = items.value.map(item => ({ dueDate: item.dueDate, amount: Number(item.amount) }))
  if (await write(() => api.schedule(props.contractId, body, props.paidAmount), '已排分期')) scheduleOpen.value = false
}

const change = ref<{ kind: 'move' | 'writeOff'; row: ReceivableState; no: number } | null>(null)
const dueDate = ref('')
const reason = ref('')
function openChange(kind: 'move' | 'writeOff', row: ReceivableState, no: number) {
  change.value = { kind, row, no }
  dueDate.value = row.dueDate ?? ''
  reason.value = dialogError.value = ''
}
async function submitChange() {
  const target = change.value
  const why = reason.value.trim()
  if (!target?.row.id || !why) return
  const { id, outstanding: owed } = target.row
  if (await write(() => target.kind === 'move' ? api.move(id, dueDate.value, why) : api.writeOff(id, why, owed),
    target.kind === 'move' ? '已改到期日' : '已沖銷')) change.value = null
}
</script>

<template>
  <section class="card card-pad" data-testid="instalments">
    <div class="head">
      <h2>分期</h2>
      <button v-if="canSchedule" type="button" class="btn btn-secondary btn-small" @click="openSchedule">{{ scheduled ? '重新排期' : '排分期' }}</button>
    </div>
    <p v-if="!scheduled" class="text-secondary hint">尚未排分期，未付 {{ money(outstanding) }}</p>
    <ul v-else>
      <li v-for="(row, index) in states" :key="row.id ?? 'unscheduled'">
        <div class="main">
          <p class="title">
            <b>{{ row.id ? `第 ${instalmentNo(index)} 期` : '未排期' }}</b>
            <AppBadge v-if="badge(row)" :label="badge(row)!.label" :variant="badge(row)!.variant" />
          </p>
          <p class="caption">
            <template v-if="row.dueDate">{{ row.dueDate }} 到期・</template>應收 {{ money(row.amount) }}<template v-if="Number(row.paid)">・已收 {{ money(row.paid) }}</template><template v-if="Number(row.writtenOff)">・沖銷 {{ money(row.writtenOff) }}</template>
          </p>
        </div>
        <strong v-if="Number(row.outstanding)" class="owed">未收 {{ money(row.outstanding) }}</strong>
        <div v-if="canManage && row.id && Number(row.outstanding)" class="actions">
          <button type="button" class="btn btn-tinted-gray btn-small" @click="openChange('move', row, instalmentNo(index))">改日期</button>
          <button type="button" class="btn btn-danger btn-small" @click="openChange('writeOff', row, instalmentNo(index))">沖銷</button>
        </div>
      </li>
    </ul>

    <AppModal v-model="scheduleOpen" title="排分期" :dismissible="!saving">
      <form id="schedule-form" @submit.prevent="submitSchedule">
        <p class="text-secondary hint">未付 {{ money(outstanding) }}，各期合計必須相同。</p>
        <div v-for="(item, index) in items" :key="index" class="item">
          <span class="item__no">第 {{ index + 1 }} 期</span>
          <input v-model="item.dueDate" type="date" class="input" :min="items[index - 1]?.dueDate" :aria-label="`第 ${index + 1} 期到期日`" required>
          <input v-model="item.amount" type="number" inputmode="decimal" min="0.01" step="0.01" class="input" :aria-label="`第 ${index + 1} 期金額`" required>
          <button type="button" class="btn btn-tinted-gray btn-small" :disabled="items.length === 1" :aria-label="`移除第 ${index + 1} 期`" @click="items.splice(index, 1)">移除</button>
        </div>
        <button type="button" class="btn btn-secondary btn-small" :disabled="items.length >= 24" @click="addItem">新增一期</button>
      </form>
      <template #footer>
        <p v-if="dialogError" class="dialog-error" role="alert">{{ dialogError }}</p>
        <p v-else-if="left" class="dialog-error" data-testid="schedule-left">{{ left > 0 ? '還差' : '超過' }} {{ money(Math.abs(left)) }}</p>
        <button type="button" class="btn btn-tinted-gray" :disabled="saving" @click="scheduleOpen = false">取消</button>
        <button type="submit" form="schedule-form" class="btn btn-primary" :disabled="saving || !!left">{{ saving ? '儲存中…' : '儲存' }}</button>
      </template>
    </AppModal>

    <AppModal :model-value="!!change" :title="change?.kind === 'move' ? '改到期日' : '沖銷未收金額'" max-width="sm" :dismissible="!saving" @update:model-value="change = null">
      <form v-if="change" id="instalment-form" @submit.prevent="submitChange">
        <p class="hint">第 {{ change.no }} 期・未收 {{ money(change.row.outstanding) }}</p>
        <p v-if="change.kind === 'writeOff'" class="text-secondary hint">沖銷後這筆錢不再向會員收取，也不算收入。</p>
        <label v-else class="field"><span class="field__label">到期日</span>
          <input v-model="dueDate" type="date" class="input" required>
        </label>
        <label class="field"><span class="field__label">原因</span>
          <textarea v-model="reason" class="textarea" rows="3" maxlength="500" required />
        </label>
      </form>
      <template #footer>
        <p v-if="dialogError" class="dialog-error" role="alert">{{ dialogError }}</p>
        <button type="button" class="btn btn-tinted-gray" :disabled="saving" @click="change = null">取消</button>
        <button type="submit" form="instalment-form" class="btn" :class="change?.kind === 'writeOff' ? 'btn-solid-danger' : 'btn-primary'" :disabled="saving || !reason.trim()">
          {{ saving ? '處理中…' : change?.kind === 'writeOff' ? '確認沖銷' : '儲存' }}
        </button>
      </template>
    </AppModal>
  </section>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; min-height: 36px; margin-bottom: var(--space-md); }
.head h2 { margin: 0; font-size: 17px; font-weight: 600; }
.hint { margin: 0 0 12px; }
ul { list-style: none; margin: 0; padding: 0; }
li { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; padding: 12px 0; }
li + li { border-top: 1px solid var(--color-divider); }
.main { flex: 1 1 200px; min-width: 0; }
.main p { margin: 0; }
.title { display: flex; align-items: center; gap: 8px; }
.owed { font-variant-numeric: tabular-nums; white-space: nowrap; }
.actions { display: flex; gap: 8px; }
.item { display: grid; grid-template-columns: auto 1fr 1fr auto; align-items: center; gap: 8px; margin-bottom: 12px; }
.item > * { min-width: 0; }
.item__no { font-size: var(--fs-footnote); white-space: nowrap; }
.field + .field { margin-top: 12px; }
.textarea { height: auto; resize: vertical; }
.dialog-error { flex: 1; align-self: center; margin: 0; color: var(--color-error-ink); font-size: var(--fs-footnote); }

@media (max-width: 640px) {
  .item { grid-template-columns: 1fr auto; }
  .item .input { grid-column: 1 / -1; }
  .item .btn { grid-area: 1 / 2; }
}
</style>
