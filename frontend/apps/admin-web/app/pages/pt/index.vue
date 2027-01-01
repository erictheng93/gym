<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { taipeiDate } from '@gym-nexus/shared/utils'
import AppModal from '@ui/components/feedback/AppModal.vue'
import SignatureInk from '~/components/SignatureInk.vue'
import type { PtSignature, StaffPtSession } from '~/composables/usePtSessions'
import { LABELS } from '~/constants'

definePageMeta({ middleware: 'auth' })
const { list, cancel, signature, markAttendance } = usePtSessions()
const { user } = useAuth()
const { branches, fetchBranches } = useBranches()
const toast = useToast()
const labels = { BOOKED: '已預約', COMPLETED: '已到', NO_SHOW: '未到', CANCELLED: '已取消' }
const methods = { QR: 'QR', MANUAL: '手動', SIGNATURE: '簽名' }
// Cancelling, marking for the coach and reading signatures are all for store managers and up.
const isManager = computed(() => ['admin', 'manager'].includes(user.value?.role ?? ''))

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const today = taipeiDate.format(new Date())
const filters = reactive({ from: today, to: addDays(today, 6), branchId: '', status: '' })
const rows = ref<StaffPtSession[]>([])
const page = ref(1)
const pages = ref(1)
const loading = ref(true)
const error = ref('')
let queryVersion = 0
let loadedQuery = ''
async function load() {
  const version = ++queryVersion
  const query = JSON.stringify([filters, page.value])
  loading.value = true
  error.value = ''
  try {
    const result = await list({ ...filters, page: page.value })
    if (version !== queryVersion) return
    rows.value = result.data ?? []
    loadedQuery = query
    pages.value = Math.max(1, result.pagination?.totalPages ?? 1)
    if (page.value > pages.value) page.value = pages.value
  } catch (e) {
    if (version !== queryVersion) return
    error.value = e instanceof Error ? e.message : '載入教練課失敗'
    // Rows of another filter or page must not pose as this one
    if (query !== loadedQuery) rows.value = []
  } finally {
    if (version === queryVersion) loading.value = false
  }
}
watch(filters, () => { if (page.value === 1) load(); else page.value = 1 })
watch(page, load)
onMounted(() => { fetchBranches(); load() })

const signedLesson = ref<StaffPtSession | null>(null)
const signed = ref<PtSignature | null>(null)
const signatureError = ref('')
let signatureRequest = 0
async function openSignature(row: StaffPtSession) {
  const request = ++signatureRequest
  signedLesson.value = row
  signed.value = null
  signatureError.value = ''
  try {
    const { data } = await signature(row.id)
    if (!data) throw new Error('簽名載入失敗')
    if (request === signatureRequest) signed.value = data
  } catch (e) {
    if (request === signatureRequest) signatureError.value = e instanceof Error ? e.message : '簽名載入失敗'
  }
}

function closeSignature() {
  signatureRequest++
  signedLesson.value = signed.value = null
}

const signedTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
})

const cancelTarget = ref<StaffPtSession | null>(null)
const cancelFollowing = ref(false)
const cancelWholeGroup = ref(false)
const cancelReason = ref('')
const cancelPreviewDates = ref<string[]>([])
const cancelPreviewAffected = ref(0)
const cancelPreviewLoading = ref(false)
const cancelPreviewError = ref('')
const cancelBusy = ref(false)
const needsPreview = computed(() => cancelFollowing.value || cancelWholeGroup.value)
const canConfirm = computed(() => !cancelBusy.value && (!needsPreview.value ||
  (!cancelPreviewLoading.value && !cancelPreviewError.value && cancelPreviewDates.value.length > 0)))
let cancelPreviewSeq = 0

const started = (row: StaffPtSession) => Date.parse(`${row.sessionDate}T${row.startTime.slice(0, 5)}+08:00`) <= Date.now()
const cancelTargetStarted = computed(() => !!cancelTarget.value && started(cancelTarget.value))

function openCancelModal(row: StaffPtSession) {
  cancelTarget.value = row
  cancelFollowing.value = false
  cancelWholeGroup.value = false
  cancelReason.value = ''
  cancelPreviewDates.value = []
  cancelPreviewError.value = ''
  cancelPreviewLoading.value = false
}

function closeCancelModal() {
  cancelPreviewSeq++
  cancelTarget.value = null
}

watch([cancelFollowing, cancelWholeGroup], async ([following, wholeGroup]) => {
  const seq = ++cancelPreviewSeq
  const target = cancelTarget.value
  cancelPreviewDates.value = []
  cancelPreviewAffected.value = 0
  cancelPreviewError.value = ''
  if (!needsPreview.value || !target) {
    cancelPreviewLoading.value = false
    return
  }
  cancelPreviewLoading.value = true
  try {
    const { data } = await cancel(target.id, { following, ...(wholeGroup && { wholeGroup }), preview: true })
    if (seq !== cancelPreviewSeq) return
    if (!data?.dates.length || (wholeGroup && !data.affected)) {
      cancelPreviewError.value = '無法確認取消範圍，請重新選擇。'
      return
    }
    cancelPreviewDates.value = data.dates
    cancelPreviewAffected.value = data.affected
  } catch (e) {
    if (seq === cancelPreviewSeq) {
      cancelPreviewError.value = (e as { data?: { error?: string } }).data?.error
        || (e instanceof Error ? e.message : '無法確認取消範圍')
    }
  } finally {
    if (seq === cancelPreviewSeq) cancelPreviewLoading.value = false
  }
})

async function confirmCancel() {
  const target = cancelTarget.value
  if (!target || !canConfirm.value) return
  cancelBusy.value = true
  try {
    const reason = cancelReason.value.trim() || undefined
    const res = await cancel(target.id, {
      reason, following: cancelFollowing.value, ...(cancelWholeGroup.value && { wholeGroup: true }), preview: false
    })
    const count = res?.data?.dates?.length ?? 1
    toast.success(needsPreview.value ? `已取消 ${count} 堂預約` : '已取消預約')
    closeCancelModal()
    const row = rows.value.find(item => item.id === target.id)
    if (row) row.status = 'CANCELLED'
    load()
  } catch (e) {
    toast.error((e as { data?: { error?: string } }).data?.error || (e instanceof Error ? e.message : '取消失敗'))
  } finally {
    cancelBusy.value = false
  }
}

// Roll call on the coach's behalf (decision 135)
const canMark = (row: StaffPtSession) => row.status !== 'CANCELLED' && !row.attendanceCorrected && started(row)
const markTarget = ref<StaffPtSession | null>(null)
const markAttended = ref<boolean | null>(null)
const markReason = ref('')
const markError = ref('')
const markBusy = ref(false)
const markCharge = computed(() => {
  const row = markTarget.value
  if (!row || markAttended.value === null) return ''
  const charged = markAttended.value || row.deductNoShow
  if (charged === row.countDeducted) return charged ? '這堂已扣過 1 堂，不會再扣。' : '不會扣堂。'
  return charged ? '會扣 1 堂。' : '會退回已扣的 1 堂。'
})

function openMarkModal(row: StaffPtSession) {
  markTarget.value = row
  // A lesson already marked can only change to the other result.
  markAttended.value = row.status === 'BOOKED' ? null : row.status === 'NO_SHOW'
  markReason.value = markError.value = ''
}

async function confirmMark() {
  const target = markTarget.value
  const attended = markAttended.value
  const reason = markReason.value.trim()
  if (!target || attended === null || !reason || markBusy.value) return
  markBusy.value = true
  markError.value = ''
  try {
    await markAttendance(target.id, attended, reason)
    toast.success(`已將${target.memberName}補點為${attended ? '已到' : '未到'}`)
    markTarget.value = null
    const row = rows.value.find(item => item.id === target.id)
    if (row) {
      Object.assign(row, { status: attended ? 'COMPLETED' : 'NO_SHOW', attendanceMethod: 'MANUAL',
        countDeducted: attended || row.deductNoShow, attendanceCorrected: row.status !== 'BOOKED' })
    }
    load()
  } catch (e) {
    markError.value = (e as { data?: { error?: string } }).data?.error || (e instanceof Error ? e.message : '補點名失敗')
  } finally {
    markBusy.value = false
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
    <p v-if="error" role="alert">{{ error }} <button class="btn" @click="load">重試</button></p>
    <p v-if="loading && !rows.length" role="status">載入中…</p>
    <p v-else-if="!rows.length && !error" class="empty-state">沒有符合條件的教練課</p>
    <div v-else-if="rows.length" class="card table-wrap" :class="{ 'is-refreshing': loading }" :aria-busy="loading">
      <table>
        <thead><tr><th>日期與時間</th><th>分店</th><th>教練</th><th>會員</th><th>狀態</th><th v-if="isManager">操作</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id">
            <td>
              {{ row.sessionDate }} {{ row.startTime.slice(0, 5) }}–{{ row.endTime.slice(0, 5) }}
              <div v-if="row.groupSize > 1 || row.planGroupSize !== row.groupSize" class="lesson-labels">
                <span v-if="row.groupSize > 1" class="badge badge-purple">{{ LABELS.PT_GROUP_SIZE[row.groupSize - 1] }}・{{ row.groupCount }}／{{ row.groupSize }} 人</span>
                <span v-else class="badge">一對一</span>
                <span v-if="row.planGroupSize !== row.groupSize" class="badge badge-warning">{{ LABELS.PT_GROUP_SIZE[row.planGroupSize - 1] }}套票</span>
              </div>
            </td>
            <td data-label="分店">{{ row.branchName }}</td>
            <td data-label="教練">{{ row.coachName }}</td>
            <td data-label="會員">{{ row.memberName }}</td>
            <td class="session-status">{{ labels[row.status] }}<span v-if="row.attendanceMethod" class="badge method">{{ methods[row.attendanceMethod] }}</span><span v-else-if="row.status === 'COMPLETED' || row.status === 'NO_SHOW'" class="badge method">未記錄</span><small v-if="row.cancelReason">（{{ row.cancelReason }}）</small></td>
            <td v-if="isManager" class="actions"><button v-if="canMark(row)" class="btn btn-secondary" @click="openMarkModal(row)">補點名</button><button v-if="row.status === 'BOOKED'" class="btn btn-secondary" @click="openCancelModal(row)">取消預約</button><button v-if="row.hasSignature" class="btn btn-secondary" @click="openSignature(row)">查看簽名</button></td>
          </tr>
        </tbody>
      </table>
    </div>
    <nav v-if="pages > 1" class="filters" aria-label="教練課分頁">
      <button class="btn" :disabled="page <= 1" @click="page--">上一頁</button>{{ page }} / {{ pages }}
      <button class="btn" :disabled="page >= pages" @click="page++">下一頁</button>
    </nav>

    <AppModal :model-value="!!signedLesson" title="學員簽名" max-width="md" @update:model-value="closeSignature">
      <div v-if="signedLesson" class="signature">
        <p><strong>{{ signedLesson.memberName }}</strong> · {{ signedLesson.sessionDate }} {{ signedLesson.startTime.slice(0, 5) }} · {{ signedLesson.coachName }}</p>
        <template v-if="signed">
          <SignatureInk :strokes="signed.strokes" class="signature__ink" />
          <p class="signature__note">簽署時間 {{ signedTime.format(new Date(signed.signedAt)) }}。每次查看都會留下紀錄。</p>
        </template>
        <p v-else-if="signatureError" role="alert" class="cancel-error">{{ signatureError }} <button class="btn btn-secondary" @click="openSignature(signedLesson)">重試</button></p>
        <p v-else role="status">載入中…</p>
      </div>
    </AppModal>

    <AppModal
      :model-value="!!markTarget"
      title="補點名"
      max-width="md"
      @update:model-value="v => { if (!v && !markBusy) markTarget = null }"
    >
      <form v-if="markTarget" class="cancel-modal-body" @submit.prevent="confirmMark">
        <p>{{ markTarget.memberName }} · {{ markTarget.sessionDate }} {{ markTarget.startTime.slice(0, 5) }} · {{ markTarget.coachName }}</p>
        <div v-if="markTarget.status === 'BOOKED'" class="cancel-radios" role="radiogroup" aria-label="點名結果">
          <label><input v-model="markAttended" name="mark-attended" type="radio" :value="true" :disabled="markBusy"> 已到</label>
          <label><input v-model="markAttended" name="mark-attended" type="radio" :value="false" :disabled="markBusy"> 未到</label>
        </div>
        <p v-else>由「{{ labels[markTarget.status] }}」更正為「{{ markAttended ? '已到' : '未到' }}」。教練課點名只能更正一次。</p>
        <p aria-live="polite">{{ markCharge }}<template v-if="markTarget.groupCount > 1">只補點這位學員，同堂其他人不變。</template></p>
        <label class="cancel-reason">
          補點原因
          <input v-model="markReason" type="text" class="input" maxlength="500" required :disabled="markBusy" placeholder="例如：教練忘記點名">
        </label>
        <p v-if="markError" role="alert" class="cancel-error">{{ markError }}</p>
        <div class="cancel-actions">
          <button type="button" class="btn btn-secondary" :disabled="markBusy" @click="markTarget = null">返回</button>
          <button type="submit" class="btn btn-primary" :disabled="markBusy || markAttended === null || !markReason.trim()">{{ markBusy ? '處理中…' : '確認補點' }}</button>
        </div>
      </form>
    </AppModal>

    <AppModal
      :model-value="!!cancelTarget"
      title="取消教練課預約"
      max-width="md"
      @update:model-value="v => { if (!v && !cancelBusy) closeCancelModal() }"
    >
      <div v-if="cancelTarget" class="cancel-modal-body">
        <p>{{ cancelTarget.memberName }} · {{ cancelTarget.sessionDate }} {{ cancelTarget.startTime.slice(0, 5) }}</p>
        <div v-if="cancelTarget.groupId" class="cancel-radios" role="group" aria-label="取消對象">
          <label>
            <input v-model="cancelWholeGroup" name="cancel-scope" type="radio" :value="false" :disabled="cancelBusy">
            只取消這位
          </label>
          <label>
            <input v-model="cancelWholeGroup" name="cancel-scope" type="radio" :value="true" :disabled="cancelBusy">
            取消整堂
          </label>
        </div>
        <div class="cancel-radios" role="group" aria-label="取消日期">
          <label>
            <input v-model="cancelFollowing" name="cancel-dates" type="radio" :value="false" :disabled="cancelBusy">
            只取消這堂
          </label>
          <label v-if="!cancelTargetStarted">
            <input v-model="cancelFollowing" name="cancel-dates" type="radio" :value="true" :disabled="cancelBusy">
            這堂與之後的同一時段
          </label>
        </div>

        <div v-if="needsPreview" class="cancel-preview" aria-live="polite">
          <p v-if="cancelPreviewLoading" role="status">查詢可取消的日期中…</p>
          <p v-else-if="cancelPreviewError" role="alert" class="cancel-error">{{ cancelPreviewError }}</p>
          <div v-else-if="cancelPreviewDates.length">
            <p>將取消 {{ cancelPreviewDates.length }} 堂<span v-if="cancelWholeGroup">，共 {{ cancelPreviewAffected }} {{ cancelPreviewDates.length > 1 ? '人次' : '人' }}</span></p>
            <ul>
              <li v-for="d in cancelPreviewDates" :key="d">{{ d }}</li>
            </ul>
          </div>
        </div>

        <label class="cancel-reason">
          取消原因（選填）
          <input v-model="cancelReason" type="text" class="input" maxlength="500" :disabled="cancelBusy" placeholder="例如：學員改期">
        </label>

        <div class="cancel-actions">
          <button type="button" class="btn btn-secondary" :disabled="cancelBusy" @click="closeCancelModal">返回</button>
          <button
            type="button"
            class="btn btn-danger"
            :disabled="!canConfirm"
            @click="confirmCancel"
          >
            {{ cancelBusy ? '處理中…' : (needsPreview && cancelPreviewDates.length ? `確認取消 ${cancelPreviewDates.length} 堂` : '確認取消') }}
          </button>
        </div>
      </div>
    </AppModal>
  </main>
</template>

<style scoped>
.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem; margin-block: 1rem; }
.filters label { display: grid; gap: .25rem; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: .75rem 1rem; text-align: start; }
td { overflow-wrap: anywhere; }
.lesson-labels { display: flex; flex-wrap: wrap; gap: .25rem; margin-top: .375rem; font-variant-numeric: tabular-nums; }
.method { margin-inline-start: .5rem; }
.actions .btn { margin: .25rem .5rem .25rem 0; }
.signature { display: grid; gap: 1rem; }
.signature p { margin: 0; overflow-wrap: anywhere; }
.signature__ink { height: 200px; stroke-width: 4; }
.signature__note { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.cancel-modal-body { display: grid; gap: 1rem; }
.cancel-radios { display: grid; }
.cancel-radios + .cancel-radios { border-top: 1px solid var(--color-divider); padding-top: .5rem; }
.cancel-radios label { display: flex; align-items: center; gap: .5rem; cursor: pointer; min-height: 44px; }
.cancel-preview ul { margin: .5rem 0 0; padding-inline-start: 1.25rem; display: grid; gap: .25rem; max-height: 12rem; overflow-y: auto; }
.cancel-error { color: var(--color-error-ink); }
.cancel-reason { display: grid; gap: .375rem; }
.cancel-actions { display: flex; justify-content: flex-end; gap: .75rem; margin-top: .5rem; }

@media (max-width: 768px) {
  table, tbody { display: block; }
  thead, .actions:empty { display: none; }
  tr { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 8px; padding: 16px; }
  tr + tr { border-top: 1px solid var(--color-divider); }
  td { padding: 0; }
  td:first-child { grid-column: 1 / -1; font-weight: 600; }
  td[data-label]::before { content: attr(data-label); display: block; font-size: var(--fs-caption); color: var(--color-text-secondary); }
  .session-status { grid-column: 1 / -1; align-self: center; }
  tr:has(button) .session-status { grid-column: 1; }
  .actions { grid-column: 2 / -1; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .5rem; }
  .actions .btn { min-height: 44px; margin: 0; }
}
</style>
