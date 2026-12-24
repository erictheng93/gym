<script setup lang="ts">
/** 特休額度：人資逐人輸入每年的特休與上年遞延天數（決策 112） */
import type { AnnualLeaveQuota } from '~/types/schema'
import { useLeaveRequests } from '~/composables/hr/useLeaveRequests'
import { apiErrorMessage } from '~/utils/api-error'
import { todayTaipei } from '~/utils/resign-date'

const emit = defineEmits<{ loaded: [count: number] }>()
const { fetchAnnualQuotas, saveAnnualQuota } = useLeaveRequests()

const thisYear = Number(todayTaipei().slice(0, 4))
const year = ref(thisYear)
type Row = AnnualLeaveQuota & { total: number | string; carried: number | string; saving: boolean }
const rows = ref<Row[]>([])
const isLoading = ref(true)
const failed = ref(false)

const load = async () => {
  const requested = year.value
  isLoading.value = true
  failed.value = false
  try {
    const data = await fetchAnnualQuotas(requested)
    if (requested !== year.value) return // a newer year was picked meanwhile
    rows.value = data.map(row => ({ ...row, total: row.total_days ?? '', carried: row.carried_over_days ?? 0, saving: false }))
    emit('loaded', data.length)
  } catch (error) {
    if (requested !== year.value) return
    console.error('Failed to fetch annual leave quotas:', error)
    rows.value = []
    failed.value = true
  } finally {
    if (requested === year.value) isLoading.value = false
  }
}
onMounted(load)
watch(year, load)

const taken = (row: Row) => (row.used_days ?? 0) + (row.pending_days ?? 0)
const isDays = (value: number | string) => value !== '' && Number(value) >= 0 && Number(value) <= 365 && Number(value) * 2 % 1 === 0
const rowError = (row: Row) => {
  if (row.total === '' && row.total_days === null) return ''
  if (!isDays(row.total) || !isDays(row.carried)) return '請輸入 0 至 365 天，最小單位 0.5 天'
  if (Number(row.total) + Number(row.carried) < taken(row)) return `不可低於已使用與待審核的 ${taken(row)} 天`
  return ''
}
const isChanged = (row: Row) => row.total !== '' &&
  (Number(row.total) !== row.total_days || Number(row.carried) !== (row.carried_over_days ?? 0))

const save = async (row: Row) => {
  if (row.saving || !isChanged(row) || rowError(row)) return
  row.saving = true
  try {
    Object.assign(row, await saveAnnualQuota(row.employee_id, year.value, Number(row.total), Number(row.carried)))
    useToast().success(`已儲存 ${row.full_name} 的特休額度`)
  } catch (error) {
    console.error('Save annual leave quota failed:', error)
    useToast().error(apiErrorMessage(error, '儲存特休額度失敗，請稍後再試'))
  } finally {
    row.saving = false
  }
}
</script>

<template>
  <div>
    <div class="quota-bar">
      <label class="quota-year">
        <span>年度</span>
        <select v-model.number="year" class="select">
          <option v-for="option in [thisYear - 1, thisYear, thisYear + 1]" :key="option" :value="option">{{ option }} 年</option>
        </select>
      </label>
      <p>員工要有當年度的額度才能申請特休</p>
    </div>

    <LoadingState v-if="isLoading" />
    <EmptyState v-else-if="failed" title="無法載入特休額度" icon="calendar" action-label="重試" @action="load" />
    <EmptyState v-else-if="rows.length === 0" title="沒有可設定額度的員工" icon="calendar" />
    <ul v-else class="quota-list">
      <li v-for="row in rows" :key="row.employee_id" class="quota-row">
        <div class="quota-who">
          <b>{{ row.full_name }}</b>
          <span v-if="row.total_days === null" class="badge badge-warning">未設定</span>
          <small>{{ row.branch_name }}<template v-if="row.hire_date"> · {{ row.hire_date }} 到職</template></small>
        </div>
        <label class="quota-field">
          <span>年度特休（天）</span>
          <input v-model="row.total" class="input" type="number" inputmode="decimal" min="0" max="365" step="0.5" :aria-label="`${row.full_name} 年度特休天數`" @keyup.enter="save(row)" />
        </label>
        <label class="quota-field">
          <span>上年遞延（天）</span>
          <input v-model="row.carried" class="input" type="number" inputmode="decimal" min="0" max="365" step="0.5" :aria-label="`${row.full_name} 上年遞延天數`" @keyup.enter="save(row)" />
        </label>
        <div class="quota-used">已使用 {{ row.used_days ?? 0 }} · 待審核 {{ row.pending_days ?? 0 }}</div>
        <button class="btn btn-secondary" :disabled="row.saving || !isChanged(row) || !!rowError(row)" :aria-label="`儲存 ${row.full_name} 的特休額度`" @click="save(row)">
          {{ row.saving ? '儲存中…' : '儲存' }}
        </button>
        <p v-if="rowError(row)" class="quota-error" role="alert">{{ rowError(row) }}</p>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.quota-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 0 20px 16px;
  font-size: 13px;
  color: var(--color-text-secondary);
}

.quota-year {
  display: flex;
  align-items: center;
  gap: 8px;
}

.quota-year .select {
  width: auto;
}

.quota-list {
  margin: 0;
  padding: 0;
  list-style: none;
  container-type: inline-size;
}

.quota-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 120px 120px 150px auto;
  gap: 8px 16px;
  align-items: end;
  padding: 16px 20px;
  border-top: 1px solid var(--color-divider);
}

.quota-who {
  align-self: center;
}

.quota-who b {
  margin-right: 8px;
  font-size: 15px;
  font-weight: 600;
}

.quota-who small {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  color: var(--color-text-secondary);
}

.quota-field span {
  display: block;
  margin-bottom: 4px;
  font-size: 12px;
  color: var(--color-text-secondary);
}

.quota-field .input {
  width: 100%;
  font-variant-numeric: tabular-nums;
}

.quota-used {
  align-self: center;
  font-size: 13px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.quota-row .btn {
  height: 44px;
}

.quota-error {
  grid-column: 1 / -1;
  margin: 0;
  font-size: 13px;
  color: var(--color-error-ink);
}

@container (max-width: 760px) {
  .quota-row {
    grid-template-columns: 1fr 1fr;
  }

  .quota-who {
    grid-column: 1 / -1;
  }
}
</style>
