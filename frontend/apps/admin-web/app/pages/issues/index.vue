<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import type { IssueReport, IssueReportDetail, IssueReportUpdate, IssueStatus } from '~/composables/useIssueReports'

definePageMeta({ middleware: 'auth' })
const { list, get, update } = useIssueReports()
const { branches, fetchBranches } = useBranches()
const { fetchAllEmployees } = useEmployees()
const { jobTitles, fetchJobTitles } = useJobTitles()
const toast = useToast()
const statusLabels: Record<IssueStatus, string> = { SUBMITTED: '已提交', IN_PROGRESS: '處理中', RESOLVED: '已解決', CLOSED: '已關閉' }
// CLOSED stays in the data model but the back office does not offer it (decision 26).
const statusOptions = ['SUBMITTED', 'IN_PROGRESS', 'RESOLVED'] as const
// Mirrors the PATCH transition table in backend/src/routes/issue-reports.ts.
const nextStatuses: Record<IssueStatus, IssueStatus[]> = { SUBMITTED: ['IN_PROGRESS', 'RESOLVED', 'CLOSED'], IN_PROGRESS: ['RESOLVED', 'CLOSED'], RESOLVED: ['IN_PROGRESS', 'CLOSED'], CLOSED: [] }
// Same codes as COACH_JOB_TITLES in backend/src/services/coach-jwt.ts: coaches cannot handle issue reports.
const coachTitleCodes = ['COACH', 'SRCOACH']
const statusBadge: Record<IssueStatus, string> = { SUBMITTED: 'badge-warning', IN_PROGRESS: 'badge-accent', RESOLVED: 'badge-success', CLOSED: '' }
const typeLabels = { EQUIPMENT: '器材問題', SERVICE: '服務問題', SUGGESTION: '建議', COMPLAINT: '投訴' }
const filters = reactive({ status: '', branchId: '' })
const rows = ref<IssueReport[]>([])
const page = ref(1)
const pages = ref(1)
const loading = ref(true)
const error = ref('')
const employees = ref<{ id: string; fullName: string; branchId: string | null; jobTitleId: string | null }[]>([])
let queryVersion = 0
let shownQuery = ''
let detailVersion = 0
const formatTime = (value: string) => new Date(value).toLocaleString('zh-TW', { dateStyle: 'short', timeStyle: 'short' })

async function load() {
  const version = ++queryVersion
  const query = JSON.stringify([filters.status, filters.branchId, page.value])
  loading.value = true
  error.value = ''
  try {
    const result = await list({ ...filters, page: page.value })
    if (version !== queryVersion) return
    rows.value = result.data ?? []
    shownQuery = query
    pages.value = Math.max(1, result.pagination?.totalPages ?? 1)
  } catch (e) {
    if (version !== queryVersion) return
    error.value = e instanceof Error ? e.message : '載入問題回報失敗'
    // A failed reload keeps its rows; rows of another filter must not stay
    if (query !== shownQuery) rows.value = []
  } finally {
    if (version === queryVersion) loading.value = false
  }
}
watch(filters, () => { if (page.value === 1) load(); else page.value = 1 })
watch(page, load)
onMounted(async () => { fetchBranches(); fetchJobTitles(); load(); employees.value = await fetchAllEmployees() })

const selected = ref<IssueReportDetail | null>(null)
const form = reactive({ status: '' as IssueStatus | '', assignedTo: '', reply: '' })
const savingIds = ref(new Set<string>())
const panel = ref<HTMLElement | null>(null)
const coachTitleIds = computed(() => new Set(jobTitles.value.filter(t => coachTitleCodes.includes(t.code)).map(t => t.id)))
const assignees = computed(() => employees.value.filter(e => e.branchId === selected.value?.branch.id && !coachTitleIds.value.has(e.jobTitleId ?? '')))
const panelStatusOptions = computed(() => statusOptions.filter(s => s === selected.value?.status || nextStatuses[selected.value?.status ?? 'CLOSED'].includes(s)))

async function open(id: string) {
  const version = ++detailVersion
  try {
    const { data } = await get(id)
    if (!data || version !== detailVersion) return
    selected.value = data
    Object.assign(form, { status: data.status, assignedTo: data.assignedTo?.id ?? '', reply: '' })
    await nextTick()
    panel.value?.focus()
  } catch (e) {
    toast.error(e instanceof Error ? e.message : '載入問題回報失敗')
  }
}

// Reads the open report again; it never reopens a closed panel or replaces another report
async function refresh(id: string) {
  if (selected.value?.id !== id) return
  const version = ++detailVersion
  try {
    const { data } = await get(id)
    const shown = selected.value
    if (!data || version !== detailVersion || shown?.id !== id) return
    // Fields the user has not touched follow the server
    if (form.status === shown.status) form.status = data.status
    if (form.assignedTo === (shown.assignedTo?.id ?? '')) form.assignedTo = data.assignedTo?.id ?? ''
    selected.value = data
  } catch (e) {
    toast.error(e instanceof Error ? e.message : '載入問題回報失敗')
  }
}

async function submit() {
  const issue = selected.value
  if (!issue || savingIds.value.has(issue.id)) return
  const body: IssueReportUpdate = {}
  if (form.status && form.status !== issue.status) body.status = form.status
  if (form.assignedTo !== (issue.assignedTo?.id ?? '')) body.assignedTo = form.assignedTo || null
  if (form.reply.trim()) body.reply = form.reply.trim()
  if (!Object.keys(body).length) return
  savingIds.value.add(issue.id)
  try {
    await update(issue.id, body)
  } catch (e) {
    toast.error(e instanceof Error ? e.message : '更新失敗')
    return
  } finally {
    savingIds.value.delete(issue.id)
  }
  toast.success('已更新問題回報')
  const shown = selected.value
  if (shown?.id === issue.id) {
    // Cleared at once so the same reply cannot be sent twice
    if (form.reply.trim() === body.reply) form.reply = ''
    if (body.status) shown.status = body.status
    if (body.assignedTo !== undefined) {
      const name = employees.value.find(e => e.id === body.assignedTo)?.fullName ?? ''
      shown.assignedTo = body.assignedTo ? { id: body.assignedTo, name } : null
    }
  }
  await Promise.all([refresh(issue.id), load()])
}
</script>

<template>
  <main class="page">
    <header class="page-header"><h1 class="page-header__title">問題回報</h1></header>
    <div class="filters">
      <select v-model="filters.status" class="select" aria-label="狀態篩選">
        <option value="">全部狀態</option>
        <option v-for="s in statusOptions" :key="s" :value="s">{{ statusLabels[s] }}</option>
      </select>
      <select v-model="filters.branchId" class="select" aria-label="分店篩選">
        <option value="">全部分店</option>
        <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option>
      </select>
    </div>
    <p v-if="error" role="alert">{{ error }} <button class="btn" @click="load">重試</button></p>
    <p v-if="loading && !rows.length" role="status">載入中…</p>
    <p v-else-if="!rows.length && !error" class="empty-state">沒有符合條件的問題回報</p>
    <div v-else-if="rows.length" class="card table-wrap" :class="{ 'is-refreshing': loading }" :aria-busy="loading">
      <table>
        <thead><tr><th>建立時間</th><th>會員</th><th>分店</th><th>類型</th><th>標題</th><th>狀態</th><th>負責人</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id">
            <td class="nums">{{ formatTime(row.createdAt) }}</td>
            <td>{{ row.member.fullName }}<small class="text-secondary"> {{ row.member.memberCode }}</small></td>
            <td>{{ row.branch.name }}</td>
            <td>{{ typeLabels[row.type] }}</td>
            <td><button class="row-open" @click="open(row.id)">{{ row.title }}</button></td>
            <td><span class="badge" :class="statusBadge[row.status]">{{ statusLabels[row.status] }}</span></td>
            <td>{{ row.assignedTo?.name ?? '未指派' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <nav v-if="pages > 1" class="filters" aria-label="問題回報分頁">
      <button class="btn" :disabled="page <= 1" @click="page--">上一頁</button>{{ page }} / {{ pages }}
      <button class="btn" :disabled="page >= pages" @click="page++">下一頁</button>
    </nav>

    <template v-if="selected">
      <div class="scrim" @click="selected = null" />
      <aside ref="panel" class="panel" tabindex="-1" role="dialog" aria-modal="true" :aria-label="selected.title" @keydown.esc="selected = null">
        <div class="panel__head">
          <div>
            <h2>{{ selected.title }}</h2>
            <p class="caption">{{ selected.member.fullName }} · {{ selected.branch.name }} · {{ typeLabels[selected.type] }}</p>
          </div>
          <button class="btn btn-tinted-gray" aria-label="關閉" @click="selected = null">✕</button>
        </div>
        <p class="content">{{ selected.content }}</p>
        <h3 class="eyebrow">處理歷程</h3>
        <ol class="history">
          <li v-for="h in selected.statusHistory" :key="h.id">
            <span class="badge" :class="statusBadge[h.toStatus]">{{ statusLabels[h.toStatus] }}</span>
            <span class="caption">{{ formatTime(h.createdAt) }}<template v-if="h.handler"> · {{ h.handler.name }}</template></span>
            <p v-if="h.note">{{ h.note }}</p>
          </li>
        </ol>
        <form class="panel__form" @submit.prevent="submit">
          <label class="field"><span class="field__label">狀態</span>
            <select v-model="form.status" class="select" aria-label="處理狀態">
              <option v-if="!statusOptions.includes(form.status as never)" :value="form.status" disabled>{{ statusLabels[form.status as IssueStatus] }}</option>
              <option v-for="s in panelStatusOptions" :key="s" :value="s">{{ statusLabels[s] }}</option>
            </select>
          </label>
          <label class="field"><span class="field__label">負責人</span>
            <select v-model="form.assignedTo" class="select" aria-label="負責人">
              <option value="">未指派</option>
              <option v-for="e in assignees" :key="e.id" :value="e.id">{{ e.fullName }}</option>
            </select>
          </label>
          <label class="field"><span class="field__label">回覆會員</span>
            <textarea v-model="form.reply" class="textarea" maxlength="2000" placeholder="回覆內容會通知會員並顯示在處理歷程" />
          </label>
          <button class="btn btn-primary" type="submit" :disabled="savingIds.has(selected.id)">{{ savingIds.has(selected.id) ? '送出中…' : '送出' }}</button>
        </form>
      </aside>
    </template>
  </main>
</template>

<style scoped>
.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem; margin-block: 1rem; }
.filters .select { width: auto; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: .75rem 1rem; text-align: start; }
.nums { font-variant-numeric: tabular-nums; white-space: nowrap; }
.row-open { background: none; border: 0; padding: 0; color: var(--color-accent); font: inherit; cursor: pointer; text-align: start; }
.scrim { z-index: 40; }
.panel {
  position: fixed; inset-block: 0; inset-inline-end: 0; z-index: 41; width: min(440px, 100vw); overflow-y: auto;
  display: flex; flex-direction: column; gap: var(--space-md); padding: var(--space-lg);
  background: var(--color-bg-primary); box-shadow: var(--shadow-xl); border-radius: var(--radius-2xl) 0 0 var(--radius-2xl);
  animation: slide-in var(--duration-slow) var(--ease-out) both;
}
.panel__head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.panel__head h2 { font-size: var(--fs-title-3); font-weight: 600; }
.content { white-space: pre-wrap; }
.history { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 12px; }
.history li { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.history p { flex-basis: 100%; white-space: pre-wrap; }
.panel__form { display: flex; flex-direction: column; gap: var(--space-md); }
@keyframes slide-in { from { transform: translateX(100%); } }
</style>
