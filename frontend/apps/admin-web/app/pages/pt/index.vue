<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import type { StaffPtSession } from '~/composables/usePtSessions'

definePageMeta({ middleware: 'auth' })
const { list, cancel } = usePtSessions()
const { user } = useAuth()
const { branches, fetchBranches } = useBranches()
const { confirm } = useConfirm()
const toast = useToast()
const labels = { BOOKED: '已預約', COMPLETED: '已到', NO_SHOW: '未到', CANCELLED: '已取消' }
const canCancel = computed(() => ['admin', 'manager'].includes(user.value?.role ?? ''))
const filters = reactive({ from: '', to: '', branchId: '', status: '' })
const rows = ref<StaffPtSession[]>([])
const page = ref(1)
const pages = ref(1)
const loading = ref(true)
const error = ref('')
let queryVersion = 0
async function load() {
  const version = ++queryVersion
  loading.value = true
  error.value = ''
  try {
    const result = await list({ ...filters, page: page.value })
    if (version !== queryVersion) return
    rows.value = result.data ?? []
    pages.value = Math.max(1, result.pagination?.totalPages ?? 1)
    if (page.value > pages.value) page.value = pages.value
  } catch (e) {
    if (version === queryVersion) error.value = e instanceof Error ? e.message : '載入教練課失敗'
  } finally {
    if (version === queryVersion) loading.value = false
  }
}
watch(filters, () => { if (page.value === 1) load(); else page.value = 1 })
watch(page, load)
onMounted(() => { fetchBranches(); load() })

async function cancelRow(row: StaffPtSession) {
  if (!await confirm({ title: '取消教練課', message: `確定取消${row.memberName}在 ${row.sessionDate} ${row.startTime.slice(0, 5)} 的教練課？`,
    confirmText: '取消預約', confirmVariant: 'danger' })) return
  try {
    await cancel(row.id)
    toast.success('已取消預約')
    await load()
  } catch (e) {
    toast.error(e instanceof Error ? e.message : '取消失敗')
  }
}
</script>

<template>
  <main class="page">
    <header class="page-header"><h1 class="page-header__title">教練課</h1></header>
    <div class="filters">
      <label>開始日期<input v-model="filters.from" type="date" :max="filters.to || undefined"></label>
      <label>結束日期<input v-model="filters.to" type="date" :min="filters.from || undefined"></label>
      <label>分店<select v-model="filters.branchId"><option value="">全部分店</option><option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option></select></label>
      <label>狀態<select v-model="filters.status"><option value="">全部狀態</option><option v-for="(label, status) in labels" :key="status" :value="status">{{ label }}</option></select></label>
    </div>
    <p v-if="loading" role="status">載入中…</p>
    <p v-else-if="error" role="alert">{{ error }} <button class="btn" @click="load">重試</button></p>
    <p v-else-if="!rows.length" class="empty-state">沒有符合條件的教練課</p>
    <div v-else class="card table-wrap">
      <table>
        <thead><tr><th>日期與時間</th><th>分店</th><th>教練</th><th>會員</th><th>狀態</th><th v-if="canCancel">操作</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id">
            <td>{{ row.sessionDate }} {{ row.startTime.slice(0, 5) }}–{{ row.endTime.slice(0, 5) }}</td>
            <td>{{ row.branchName }}</td><td>{{ row.coachName }}</td><td>{{ row.memberName }}</td>
            <td>{{ labels[row.status] }}<span v-if="row.attendanceMethod" class="badge method">{{ row.attendanceMethod === 'QR' ? 'QR' : '手動' }}</span><span v-else-if="row.status === 'COMPLETED' || row.status === 'NO_SHOW'" class="badge method">未記錄</span><small v-if="row.cancelReason">（{{ row.cancelReason }}）</small></td>
            <td v-if="canCancel"><button v-if="row.status === 'BOOKED'" class="btn btn-secondary" @click="cancelRow(row)">取消預約</button></td>
          </tr>
        </tbody>
      </table>
    </div>
    <nav v-if="pages > 1" class="filters" aria-label="教練課分頁">
      <button class="btn" :disabled="page <= 1" @click="page--">上一頁</button>{{ page }} / {{ pages }}
      <button class="btn" :disabled="page >= pages" @click="page++">下一頁</button>
    </nav>
  </main>
</template>

<style scoped>
.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem; margin-block: 1rem; }
.filters label { display: grid; gap: .25rem; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: .75rem 1rem; text-align: start; }
.method { margin-inline-start: .5rem; }
</style>
