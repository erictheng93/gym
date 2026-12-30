<script lang="ts">
import { formatCurrency } from '@gym-nexus/shared/utils'
import type { ReceivableRow, ReceivableView } from '~/composables/useReceivables'

const VIEWS: { value: ReceivableView; label: string }[] = [
  { value: 'open', label: '全部未收' },
  { value: 'overdue', label: '逾期' },
  { value: 'ended', label: '已結束待處理' }
]
// The server keeps cents, so rounding here would show a balance nobody owes
const money = (value: number | string) => formatCurrency(value, { maximumFractionDigits: 2 })
</script>

<script setup lang="ts">
/** 應收：依到期日列出每一期未收的金額 */
import { useReceivables } from '~/composables/useReceivables'
import { useStoreManager } from '~/composables/useStoreManager'
import { apiErrorMessage } from '~/utils/api-error'
import { MESSAGES, PAGINATION, STATUS } from '~/constants'

const api = useReceivables()
const { isStoreManager } = useStoreManager()
const { branches, fetchBranches } = useBranches()

const filters = reactive({ state: 'open' as ReceivableView, branchId: '' })
const page = ref(1)
const limit = PAGINATION.DEFAULT_PAGE_SIZE
const rows = ref<ReceivableRow[]>([])
const total = ref(0)
const summary = ref({ outstanding: 0, overdue: 0 })
const loading = ref(true)
const loadError = ref('')

let request = 0
async function load() {
  const current = ++request
  loading.value = true
  loadError.value = ''
  try {
    const result = await api.list({ ...filters, page: page.value, limit })
    if (current !== request) return
    rows.value = result.rows
    total.value = result.total
    summary.value = result.summary
  } catch (error) {
    if (current === request) loadError.value = apiErrorMessage(error, '應收載入失敗')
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

// Once a contract has ended the server takes money for it from managers only
const canCollect = computed(() => filters.state !== 'ended' || isStoreManager.value)
</script>

<template>
  <div>
    <section class="card filters" aria-label="篩選應收">
      <div class="segmented" role="group" aria-label="應收狀態">
        <button v-for="view in VIEWS" :key="view.value" type="button" :aria-pressed="filters.state === view.value" @click="filters.state = view.value">{{ view.label }}</button>
      </div>
      <select v-model="filters.branchId" class="select" aria-label="分店">
        <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
        <option v-for="branch in branches" :key="branch.id" :value="branch.id">{{ branch.name }}</option>
      </select>
    </section>

    <div v-if="loadError" class="alert alert--error" role="alert">
      <span>{{ loadError }}</span>
      <button type="button" class="btn btn-secondary btn-small" @click="load">重試</button>
    </div>
    <LoadingState v-else-if="loading" :message="MESSAGES.ACTIONS.LOADING" />
    <template v-else>
      <div class="bento totals">
        <section class="card total span-6">
          <span class="stat__label">未收合計</span>
          <strong class="stat__value" data-testid="receivable-outstanding">{{ money(summary.outstanding) }}</strong>
        </section>
        <section class="card total span-6">
          <span class="stat__label">其中逾期</span>
          <strong class="stat__value overdue" data-testid="receivable-overdue">{{ money(summary.overdue) }}</strong>
        </section>
      </div>
      <div v-if="!rows.length" class="card">
        <EmptyState title="沒有未收的款項" description="符合條件的合約都已收清" icon="dollar" />
      </div>
      <ul v-else class="card card--flush">
        <li v-for="row in rows" :key="row.id ?? row.contractId">
          <div class="main">
            <p class="title">
              <b>{{ row.memberName }}</b>
              <AppBadge v-if="row.overdue" label="逾期" variant="error" />
              <AppBadge v-else-if="!row.dueDate" label="未排期" />
              <AppBadge v-if="row.contractStatus !== 'ACTIVE'" :label="STATUS.CONTRACT[row.contractStatus as keyof typeof STATUS.CONTRACT] ?? row.contractStatus" />
            </p>
            <p class="contract"><NuxtLink :to="`/contracts/${row.contractId}`">{{ row.contractNo }}</NuxtLink></p>
            <p class="caption">
              <template v-if="row.dueDate">{{ row.dueDate }} 到期・</template>{{ row.branchName }}・應收 {{ money(row.amount) }}<template v-if="Number(row.paid)">・已收 {{ money(row.paid) }}</template><template v-if="Number(row.writtenOff)">・沖銷 {{ money(row.writtenOff) }}</template>
            </p>
          </div>
          <strong class="owed" :class="{ overdue: row.overdue }">{{ money(row.outstanding) }}</strong>
          <NuxtLink v-if="canCollect" class="btn btn-secondary btn-small" :to="{ path: '/payments/new', query: { contract: row.contractId, member: row.memberId } }">收款</NuxtLink>
        </li>
      </ul>
      <DataPagination v-if="total > limit" v-model="page" :total-pages="Math.ceil(total / limit)" :total="total" />
    </template>
  </div>
</template>

<style scoped>
.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 16px; margin-bottom: var(--space-md); }
.filters .select { width: auto; min-width: 150px; }
.totals { margin-bottom: var(--space-md); }
.total { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 20px; }
.total .stat__value { font-size: clamp(20px, 2.2vw, 30px); overflow-wrap: anywhere; }
.overdue { color: var(--color-error-ink); }
.alert { align-items: center; justify-content: space-between; }
ul { list-style: none; margin: 0; }
li { display: flex; align-items: center; gap: 16px; padding: 14px 20px; }
li + li { border-top: 1px solid var(--color-divider); }
.main { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.main p { margin: 0; }
.title { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.contract { font-size: var(--fs-footnote); }
.contract a { color: var(--color-accent-ink); }
.owed { font-size: 16px; font-variant-numeric: tabular-nums; white-space: nowrap; }

@media (max-width: 640px) {
  .total { grid-column: span 6; padding: 14px; }
  .filters .segmented { display: flex; width: 100%; }
  .filters .segmented button { flex: 1; padding: 0 8px; }
  .filters .select { width: 100%; }
  li { flex-wrap: wrap; gap: 8px 12px; padding: 14px 16px; }
  .main { flex-basis: 100%; }
  .owed { flex: 1; }
}
</style>
