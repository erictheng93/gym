<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useAuditLogs, type AuditChange, type AuditConflict, type AuditDetail, type AuditOperation } from '~/composables/useAuditLogs'
import { actionLabels, actorLabels, auditValue, fieldLabels, resourceLabels } from '~/constants/audit-labels'

definePageMeta({ middleware: 'auth' })

const api = useAuditLogs()
const { branches, fetchBranches } = useBranches()
const { fetchAllEmployees } = useEmployees()
const employees = ref<{ id: string; fullName: string }[]>([])
const taipeiDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' })
const time = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short' })
const today = Date.now()
const noFilters = { actorType: '', employeeId: '', userId: '', resourceType: '', resourceId: '', action: '', branchId: '' }
const filters = reactive({ from: taipeiDay.format(today - 29 * 86400000), to: taipeiDay.format(today), ...noFilters })
// userId and resourceId are only set by picking a row; these name them on the removable chips.
const picked = reactive({ userId: '', resourceId: '' })
let applied: Record<string, string> = {}
let listRequest = 0, detailRequest = 0
const rows = ref<AuditOperation[]>([])
const cursor = ref<string | null>(null)
const loading = ref(false), drawer = ref(false), confirming = ref(false), saving = ref(false)
const listError = ref(''), detailError = ref(''), submitError = ref(''), reason = ref('')
const detail = ref<AuditDetail | null>(null)
const conflicts = ref<AuditConflict[]>([])
const inverseChanges = computed(() => [...(detail.value?.changes ?? [])].reverse())
const undoLabels: Record<string, string> = { create: '刪除', delete: '重新建立' }
const conflictText = (c: AuditConflict) => [resourceLabels[c.resourceType] ?? c.resourceType, c.fields.map(k => fieldLabels[k] ?? k).join('、')].filter(Boolean).join('：')
const keys = (c: AuditChange) => Object.keys({ ...c.oldValues, ...c.newValues })
const value = (c: AuditChange, k: string, v: unknown) =>
  (/branch_id$/.test(k) && branches.value.find(b => b.id === v)?.name) || auditValue(c.resourceType, k, v)
const summary = (r: AuditOperation) => r.counts.map(({ type, action, count }) =>
  `${actionLabels[action] ?? action}${resourceLabels[type] ?? type}${count > 1 ? ' ×' + count : ''}`).join('、')
const actor = (r: AuditOperation) => [r.actor.name ?? r.actor.id, actorLabels[r.actor.type ?? ''] ?? r.actor.type].filter(Boolean).join(' · ') || '未知'
function errorBody(e: unknown) {
  return (e as { data?: {error?: string; conflicts?: AuditConflict[]} } | null)?.data
}
async function load(more = false) {
  if (more && (loading.value || !cursor.value)) return
  const request = ++listRequest
  if (!more) {
    applied = Object.fromEntries(Object.entries(filters).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]))
    cursor.value = null
  }
  loading.value = true
  listError.value = ''
  try {
    const result = await api.list(more && cursor.value ? { ...applied, cursor: cursor.value } : applied)
    if (request !== listRequest) return
    rows.value = more ? [...rows.value, ...result.data] : result.data
    cursor.value = result.nextCursor
  } catch (e) {
    if (request !== listRequest) return
    listError.value = errorBody(e)?.error ?? '操作紀錄載入失敗'
    // Rows of the previous query must not pose as this one
    if (!more) rows.value = []
  } finally {
    if (request === listRequest) loading.value = false
  }
}
function filterActor(r: AuditOperation) {
  if (!r.actor.id) return
  Object.assign(filters, noFilters, { userId: r.actor.id })
  picked.userId = actor(r)
  void load()
}
function filterResource(c: AuditChange) {
  if (!c.resourceId) return
  const single = detail.value?.changes.every(other => other.resourceId === c.resourceId)
  Object.assign(filters, noFilters, { resourceId: c.resourceId, resourceType: c.resourceType })
  picked.resourceId = [resourceLabels[c.resourceType] ?? c.resourceType, single && detail.value?.operation.subject].filter(Boolean).join(' ')
  drawer.value = false
  void load()
}
function unpick(key: 'userId' | 'resourceId') {
  filters[key] = ''
  void load()
}
async function open(id: string) {
  const request = ++detailRequest
  drawer.value = true
  detail.value = null
  detailError.value = ''
  try {
    const data = await api.detail(id)
    if (request === detailRequest) detail.value = data
  } catch (e) {
    if (request === detailRequest) detailError.value = errorBody(e)?.error ?? '操作明細載入失敗'
  }
}
function preview() {
  reason.value = ''
  submitError.value = ''
  conflicts.value = []
  confirming.value = true
}
async function submit() {
  const current = detail.value
  if (saving.value || !current?.revert.revertible || !reason.value.trim() || reason.value.trim().length > 500) return
  saving.value = true
  submitError.value = ''
  conflicts.value = []
  try {
    const { operationId } = await api.revert(current.operation.operationId, reason.value.trim())
    const row = rows.value.find(r => r.operationId === current.operation.operationId)
    if (row) row.reverted = true
    Object.assign(current.operation, { reverted: true, revertedBy: operationId })
    current.revert = { revertible: false, mode: null, reason: '這次操作已被還原', effects: [], conflicts: [] }
    confirming.value = false
  } catch (e) {
    submitError.value = errorBody(e)?.error ?? '還原失敗，請重新查看明細'
    conflicts.value = errorBody(e)?.conflicts ?? []
  } finally { saving.value = false }
}
onMounted(async () => {
  void fetchBranches(true)
  void load()
  employees.value = await fetchAllEmployees(true)
})
</script>

<template>
  <div class="page">
    <PageHeader title="操作紀錄" />
    <form class="filters card card-pad" @submit.prevent="load()">
      <label class="field"><span class="field__label">開始日期</span><input v-model="filters.from" class="input" type="date" :max="filters.to"></label>
      <label class="field"><span class="field__label">結束日期</span><input v-model="filters.to" class="input" type="date" :min="filters.from"></label>
      <label class="field"><span class="field__label">操作員工</span><select v-model="filters.employeeId" class="select"><option value="">全部員工</option><option v-for="e in employees" :key="e.id" :value="e.id">{{ e.fullName }}</option></select></label>
      <label class="field"><span class="field__label">身分</span><select v-model="filters.actorType" class="select"><option value="">全部身分</option><option v-for="(label, key) in actorLabels" :key="key" :value="key">{{ label }}</option></select></label>
      <label class="field"><span class="field__label">資料類型</span><select v-model="filters.resourceType" class="select"><option value="">全部類型</option><option v-for="(label, key) in resourceLabels" :key="key" :value="key">{{ label }}</option></select></label>
      <label class="field"><span class="field__label">動作</span><select v-model="filters.action" class="select"><option value="">全部動作</option><option v-for="(label, key) in actionLabels" :key="key" :value="key">{{ label }}</option></select></label>
      <label class="field"><span class="field__label">分店</span><select v-model="filters.branchId" class="select"><option value="">全部分店</option><option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option></select></label>
      <button class="btn btn-primary">查詢</button>
      <div v-if="filters.userId || filters.resourceId" class="picked">
        <button v-if="filters.userId" type="button" class="btn btn-secondary btn-small" title="移除篩選" @click="unpick('userId')">操作人：{{ picked.userId }}<span aria-hidden="true">✕</span></button>
        <button v-if="filters.resourceId" type="button" class="btn btn-secondary btn-small" title="移除篩選" @click="unpick('resourceId')">資料：{{ picked.resourceId }}<span aria-hidden="true">✕</span></button>
      </div>
    </form>
    <div class="table-card records" :class="{ 'is-refreshing': loading && rows.length }" :aria-busy="loading">
      <table v-if="rows.length" class="table">
        <thead><tr><th>時間</th><th>操作人</th><th>動作</th><th>狀態</th></tr></thead>
        <tbody>
          <tr v-for="r in rows" :key="r.operationId" @click="open(r.operationId)">
            <td class="when">{{ time.format(new Date(r.at)) }}</td>
            <td class="actor">
              <button v-if="r.actor.id" class="record-link" :aria-label="'篩選操作人 ' + actor(r)" @click.stop="filterActor(r)">{{ actor(r) }}</button>
              <span v-else>{{ actor(r) }}</span>
            </td>
            <td class="what"><button class="record-link"><strong v-if="r.subject">{{ r.subject }}</strong><span>{{ summary(r) }}</span></button></td>
            <td class="state"><span v-if="r.reverted" class="badge badge-warning">已還原</span><span v-else-if="r.revertsOperationId" class="badge badge-info">還原操作</span></td>
          </tr>
        </tbody>
      </table>
      <p v-if="listError" class="empty-state" role="alert">{{ listError }}</p>
      <p v-else-if="loading && !rows.length" class="empty-state" role="status">載入中…</p>
      <p v-else-if="!rows.length" class="empty-state">沒有符合條件的操作紀錄</p>
      <div v-if="cursor" class="more"><button class="btn btn-secondary" :disabled="loading" @click="load(true)">載入更多</button></div>
    </div>
    <AppModal v-model="drawer" drawer title="操作明細" max-width="lg">
      <p v-if="detailError" role="alert">{{ detailError }}</p>
      <template v-else-if="detail">
        <h3 class="title">{{ [detail.operation.subject, summary(detail.operation)].filter(Boolean).join(' · ') }}</h3>
        <p>{{ actor(detail.operation) }} · {{ time.format(new Date(detail.operation.at)) }} <span v-if="detail.operation.ipAddress">· {{ detail.operation.ipAddress }}</span></p>
        <p v-if="detail.operation.reason">{{ detail.operation.revertsOperationId ? '還原原因' : '原因' }}：{{ detail.operation.reason }}</p>
        <button v-if="detail.operation.revertsOperationId" class="btn btn-secondary btn-small" @click="open(detail.operation.revertsOperationId)">查看被還原的操作</button>
        <button v-if="detail.operation.revertedBy" class="btn btn-secondary btn-small" @click="open(detail.operation.revertedBy)">查看還原紀錄</button>
        <button v-if="detail.revert.revertible" class="btn btn-primary" @click="preview">還原此操作</button>
        <div v-else class="refusal"><strong>無法還原</strong><p>{{ detail.revert.reason }}</p><ul v-if="detail.revert.conflicts.length"><li v-for="(c, i) in detail.revert.conflicts" :key="i">{{ conflictText(c) }}</li></ul></div>
        <section v-for="c in detail.changes" :key="c.id">
          <h4>{{ actionLabels[c.action] ?? c.action }} · {{ resourceLabels[c.resourceType] ?? c.resourceType }}</h4>
          <p v-if="c.action === 'read'" class="document-id">文件編號：{{ c.resourceId }}</p>
          <button v-if="c.resourceId" class="record-link" @click="filterResource(c)">查看此筆資料的所有紀錄</button>
          <table v-if="keys(c).length">
            <thead><tr><th>欄位</th><th>原本</th><th>改為</th></tr></thead><tbody>
              <tr v-for="k in keys(c)" :key="k"><th>{{ fieldLabels[k] ?? k }}</th><td>{{ value(c, k, c.oldValues?.[k]) }}</td><td>{{ value(c, k, c.newValues?.[k]) }}</td></tr>
            </tbody>
          </table>
          <p v-if="c.redacted.length">已遮蔽：{{ c.redacted.map(k => fieldLabels[k] ?? k).join('、') }}</p>
        </section>
      </template>
      <p v-else role="status">載入中…</p>
    </AppModal>
    <AppModal :model-value="confirming" title="確認還原" @update:model-value="v => { if (!saving) confirming = v }">
      <template v-if="detail?.revert.mode === 'generic'">
        <p>還原會直接寫回原本的值，不會重新檢查業務規則。</p>
        <section v-for="c in inverseChanges" :key="c.id">
          <h4>{{ undoLabels[c.action] ?? '修改' }} · {{ resourceLabels[c.resourceType] ?? c.resourceType }}</h4>
          <table>
            <thead><tr><th>欄位</th><th v-if="c.action !== 'delete'">目前的值</th><th v-if="c.action !== 'create'">還原後的值</th></tr></thead><tbody>
              <tr v-for="k in keys(c)" :key="k"><th>{{ fieldLabels[k] ?? k }}</th><td v-if="c.action !== 'delete'">{{ value(c, k, c.newValues?.[k]) }}</td><td v-if="c.action !== 'create'">{{ value(c, k, c.oldValues?.[k]) }}</td></tr>
            </tbody>
          </table>
        </section>
      </template>
      <template v-else-if="detail">
        <p>送出後會執行：</p>
        <ul class="effects"><li v-for="effect in detail.revert.effects" :key="effect">{{ effect }}</li></ul>
      </template>
      <label class="field"><span class="field__label">還原原因</span><textarea v-model="reason" class="textarea" required maxlength="500" rows="3" /></label>
      <div v-if="submitError" role="alert">{{ submitError }}<ul v-if="conflicts.length"><li v-for="(c, i) in conflicts" :key="i">{{ conflictText(c) }}</li></ul></div>
      <template #footer><button class="btn" :disabled="saving" @click="confirming = false">取消</button><button class="btn btn-primary" :disabled="saving || !reason.trim() || reason.trim().length > 500" @click="submit">{{ saving ? '還原中…' : '確認還原' }}</button></template>
    </AppModal>
  </div>
</template>

<style scoped>
.document-id { overflow-wrap: anywhere; }
.filters { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr)); align-items: end; margin-bottom: 16px; }
.field { min-width: 0; }
.filters .btn-primary { min-height: 44px; }
.picked { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 8px; }
.records .table tbody tr { cursor: pointer; }
.records .table td { height: auto; padding-block: 12px; }
.when { font-variant-numeric: tabular-nums; }
.actor .record-link { max-width: 11rem; white-space: normal; overflow-wrap: anywhere; }
.records .what { width: 100%; white-space: normal; }
.what .record-link { display: grid; gap: 2px; color: var(--color-text-primary); }
.what .record-link span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; color: var(--color-text-secondary); }
.what strong { font-weight: 600; }
.more { display: flex; justify-content: center; padding: 16px; }
.record-link { padding: 0; color: var(--color-accent); background: none; border: 0; font: inherit; cursor: pointer; text-align: left; }
.title { overflow-wrap: anywhere; }
section { margin-block: 18px; }
.refusal { margin-top: 16px; padding: 14px 16px; border-radius: 16px; background: var(--color-bg-tertiary); }
.refusal p { margin: 4px 0 0; }
.refusal ul, .effects { margin: 8px 0 0; padding-left: 20px; }
.effects { display: grid; gap: 8px; margin-bottom: 16px; }
section table { width: 100%; border-collapse: collapse; text-align: left; table-layout: fixed; }
section th, section td { padding: 10px 8px 10px 0; border-bottom: 1px solid var(--color-divider); overflow-wrap: anywhere; vertical-align: top; }
section th { color: var(--color-text-secondary); font-weight: 500; }
[role="alert"] { color: var(--color-error-ink); }
@media (max-width: 640px) {
  .filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .filters .btn-primary { grid-column: 1 / -1; }
  .records thead { display: none; }
  .records .table, .records .table tbody { display: block; }
  .records .table tr { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 12px; padding: 14px 16px; border-top: 1px solid var(--color-divider); }
  .actor { text-align: right; }
  .actor .record-link { max-width: 100%; }
  .records .table td { padding: 0; border: 0; }
  .records .what { grid-row: 1; grid-column: 1 / -1; }
  .records .state { grid-column: 1 / -1; }
}
</style>
