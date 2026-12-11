<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useAuditLogs, type AuditChange, type AuditConflict, type AuditDetail, type AuditOperation } from '~/composables/useAuditLogs'
import { actionLabels, actorLabels, fieldLabels, resourceLabels } from '~/constants/audit-labels'

definePageMeta({ middleware: 'auth' })

const api = useAuditLogs()
const { branches, fetchBranches } = useBranches()
const taipeiDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' })
const time = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short' })
const today = Date.now()
const filters = reactive({ from: taipeiDay.format(today - 29 * 86400000), to: taipeiDay.format(today),
  actorType: '', userId: '', resourceType: '', resourceId: '', action: '', branchId: '' })
let applied: Record<string, string> = {}
let listRequest = 0, detailRequest = 0
const rows = ref<AuditOperation[]>([])
const cursor = ref<string | null>(null)
const loading = ref(false), drawer = ref(false), confirming = ref(false), saving = ref(false)
const listError = ref(''), detailError = ref(''), submitError = ref(''), reason = ref('')
const detail = ref<AuditDetail | null>(null)
const conflicts = ref<AuditConflict[]>([])
const inverseChanges = computed(() => [...(detail.value?.changes ?? [])].reverse())
// Undoing a pause runs the normal early resume: days already paused still extend the contract.
const resuming = computed(() => detail.value?.revert.mode === 'resume_contract')
const payment = computed(() => detail.value?.changes.find(c => c.resourceType === 'payments' && c.action === 'create')?.newValues)
const keys = (c: AuditChange) => Object.keys({ ...c.oldValues, ...c.newValues })
const value = (v: unknown) => v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v)
const actor = (r: AuditOperation) => [r.actor.name ?? r.actor.id, actorLabels[r.actor.type ?? ''] ?? r.actor.type].filter(Boolean).join(' · ') || '未知'
function errorBody(e: unknown) {
  return (e as { data?: {error?: string; conflicts?: AuditConflict[]} } | null)?.data
}
async function load(more = false) {
  if (more && (loading.value || !cursor.value)) return
  const request = ++listRequest
  if (!more) {
    applied = Object.fromEntries(Object.entries(filters).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]))
    rows.value = []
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
    if (request === listRequest) listError.value = errorBody(e)?.error ?? '操作紀錄載入失敗'
  } finally {
    if (request === listRequest) loading.value = false
  }
}
function filterActor(r: AuditOperation) {
  if (!r.actor.id) return
  filters.userId = r.actor.id
  filters.actorType = r.actor.type ?? ''
  void load()
}
function filterResource(c: AuditChange) {
  if (!c.resourceId) return
  filters.resourceId = c.resourceId
  filters.resourceType = c.resourceType
  drawer.value = false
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
    await api.revert(current.operation.operationId, reason.value.trim())
    const row = rows.value.find(r => r.operationId === current.operation.operationId)
    if (row) row.reverted = true
    current.operation.reverted = true
    current.revert = { revertible: false, mode: null, reason: '這次操作已被還原' }
    confirming.value = false
  } catch (e) {
    submitError.value = errorBody(e)?.error ?? '還原失敗，請重新查看明細'
    conflicts.value = errorBody(e)?.conflicts ?? []
  } finally { saving.value = false }
}
onMounted(() => { void fetchBranches(true); void load() })
</script>

<template>
  <PageContainer>
    <PageHeader title="操作紀錄" />
    <form class="filters card" @submit.prevent="load()">
      <label>開始日期<input v-model="filters.from" type="date" :max="filters.to"></label>
      <label>結束日期<input v-model="filters.to" type="date" :min="filters.from"></label>
      <label>身分<select v-model="filters.actorType"><option value="">全部身分</option><option v-for="(label, key) in actorLabels" :key="key" :value="key">{{ label }}</option></select></label>
      <label>操作人編號<input v-model="filters.userId" placeholder="UUID"></label>
      <label>資料類型<input v-model="filters.resourceType" list="audit-resources" placeholder="全部類型"><datalist id="audit-resources"><option v-for="(label, key) in resourceLabels" :key="key" :value="key">{{ label }}</option></datalist></label>
      <label>資料編號<input v-model="filters.resourceId" placeholder="UUID"></label>
      <label>動作<select v-model="filters.action"><option value="">全部動作</option><option v-for="(label, key) in actionLabels" :key="key" :value="key">{{ label }}</option></select></label>
      <label>分店<select v-model="filters.branchId"><option value="">全部分店</option><option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option></select></label>
      <button class="btn btn-primary">查詢</button>
    </form>
    <div class="card records">
      <table>
        <thead><tr><th>時間</th><th>操作人</th><th>動作</th><th>狀態</th></tr></thead>
        <tbody>
          <tr v-for="r in rows" :key="r.operationId" @click="open(r.operationId)">
            <td>{{ time.format(new Date(r.at)) }}</td><td>
              <button v-if="r.actor.id" class="record-link" :aria-label="'篩選操作人 ' + actor(r)" @click.stop="filterActor(r)">{{ actor(r) }}</button>
              <span v-else>{{ actor(r) }}</span>
            </td>
            <td><button class="record-link">{{ r.summary }}</button></td><td>{{ r.reverted ? '已還原' : '—' }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="listError" role="alert">{{ listError }}</p>
      <p v-else-if="loading" role="status">載入中…</p>
      <p v-else-if="!rows.length">沒有符合條件的操作紀錄</p>
      <button v-if="cursor" class="btn" :disabled="loading" @click="load(true)">載入更多</button>
    </div>
    <AppModal v-model="drawer" drawer title="操作明細" max-width="lg">
      <p v-if="detailError" role="alert">{{ detailError }}</p>
      <template v-else-if="detail">
        <h3>{{ detail.operation.summary }}</h3>
        <p>{{ actor(detail.operation) }} · {{ time.format(new Date(detail.operation.at)) }} <span v-if="detail.operation.ipAddress">· {{ detail.operation.ipAddress }}</span></p>
        <section v-for="c in detail.changes" :key="c.id">
          <h4>{{ actionLabels[c.action] ?? c.action }} · {{ resourceLabels[c.resourceType] ?? c.resourceType }}</h4>
          <button v-if="c.resourceId" class="record-link" @click="filterResource(c)">篩選此筆資料 · {{ c.resourceId }}</button>
          <table v-if="keys(c).length">
            <thead><tr><th>欄位</th><th>原本</th><th>改為</th></tr></thead><tbody>
              <tr v-for="k in keys(c)" :key="k"><th>{{ fieldLabels[k] ?? k }}</th><td>{{ value(c.oldValues?.[k]) }}</td><td>{{ value(c.newValues?.[k]) }}</td></tr>
            </tbody>
          </table>
          <p v-if="c.redacted.length">已遮蔽：{{ c.redacted.map(k => fieldLabels[k] ?? k).join('、') }}</p>
        </section>
        <button v-if="detail.revert.revertible" class="btn btn-primary" @click="preview">{{ resuming ? '提前恢復合約' : '還原此操作' }}</button>
        <p v-else>{{ detail.revert.reason }}</p>
      </template>
      <p v-else role="status">載入中…</p>
    </AppModal>
    <AppModal :model-value="confirming" :title="resuming ? '確認提前恢復合約' : '確認還原'" @update:model-value="v => { if (!saving) confirming = v }">
      <template v-if="detail?.revert.mode === 'generic'">
        <p>還原會直接寫回原本的值，不會重新檢查業務規則。</p>
        <section v-for="c in inverseChanges" :key="c.id">
          <h4>{{ c.action === 'delete' ? '重新建立' : '修改' }} · {{ resourceLabels[c.resourceType] ?? c.resourceType }}</h4><small>{{ c.resourceId }}</small>
          <table>
            <thead><tr><th>欄位</th><th v-if="c.action !== 'delete'">目前的值</th><th>還原後的值</th></tr></thead><tbody>
              <tr v-for="k in keys(c)" :key="k"><th>{{ fieldLabels[k] ?? k }}</th><td v-if="c.action !== 'delete'">{{ value(c.newValues?.[k]) }} →</td><td>{{ value(c.oldValues?.[k]) }}</td></tr>
            </tbody>
          </table>
        </section>
      </template>
      <p v-else-if="detail?.revert.mode === 'void_payment'">作廢收款 NT$ {{ value(payment?.amount) }}（付款日期 {{ value(payment?.payment_date) }}）。合約將回到未付／部分付款。</p>
      <p v-else-if="resuming">這不是撤銷暫停，而是讓合約從今天起提前恢復：已暫停的天數仍會計入到期日展延，並留下一筆恢復紀錄。合約狀態：暫停中 → 啟用</p>
      <label>{{ resuming ? '恢復原因' : '還原原因' }}<textarea v-model="reason" required maxlength="500" rows="3" /></label>
      <div v-if="submitError" role="alert">{{ submitError }}<ul v-if="conflicts.length"><li v-for="(c, i) in conflicts" :key="i">{{ resourceLabels[c.resourceType] ?? c.resourceType }} {{ c.resourceId }} {{ c.fields.map(k => fieldLabels[k] ?? k).join('、') }}</li></ul></div>
      <template #footer><button class="btn" :disabled="saving" @click="confirming = false">取消</button><button class="btn btn-primary" :disabled="saving || !reason.trim() || reason.trim().length > 500" @click="submit">{{ resuming ? '確認提前恢復' : '確認還原' }}</button></template>
    </AppModal>
  </PageContainer>
</template>

<style scoped>
.card { padding: 20px; border-radius: var(--radius-xl); background: var(--color-bg-primary); box-shadow: var(--shadow-sm); margin-bottom: 16px; }
.filters { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px), 1fr)); align-items: end; }
label { display: grid; gap: 5px; font-size: 0.875rem; }
input, select, textarea { min-width: 0; padding: 8px; font: inherit; color: inherit; background: var(--color-bg-primary); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.records { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; text-align: left; }
th, td { padding: 10px 8px; border-bottom: 1px solid var(--color-border); overflow-wrap: anywhere; vertical-align: top; }
th, small { color: var(--color-text-secondary); }
.records tbody tr { cursor: pointer; }
.record-link { color: var(--color-primary); background: none; border: 0; font: inherit; cursor: pointer; text-align: left; }
section { margin-block: 18px; }
[role="alert"] { color: var(--color-error); margin-block: 12px; }
</style>
