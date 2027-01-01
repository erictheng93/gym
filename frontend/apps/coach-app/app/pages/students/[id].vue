<template>
  <div class="page--mobile detail-page">
    <button class="back rise" @click="router.back()">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 19l-7-7 7-7" /></svg>返回
    </button>

    <div v-if="loading && !student" class="state-box">
      <div class="apple-spinner" />
    </div>

    <div v-else-if="!student && detailError" class="empty-state" role="status">
      <p>{{ detailError }}</p>
      <button type="button" class="btn" @click="loadDetails">重新載入</button>
    </div>
    <div v-else-if="!student" class="empty-state">
      <div class="empty-state__art">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
      </div>
      <p class="empty-state__title">找不到學員資料</p>
    </div>

    <div v-else class="detail">
      <div class="side">
        <p v-if="detailError" role="alert">{{ detailError }} <button type="button" class="btn btn-secondary" @click="loadDetails">重新載入</button></p>
        <section class="card--ink hero rise" style="--i: 1">
          <div class="who">
            <span class="avatar avatar--lg avatar--peach">{{ student.full_name.charAt(0) }}</span>
            <div class="who__name">
              <h1>{{ student.full_name }}</h1>
              <p>{{ student.member_code }}</p>
            </div>
            <span class="badge badge-ink badge--dot">{{ student.role === 'PRIMARY' ? '主教練' : '副教練' }}</span>
          </div>
          <div v-if="weightChange !== null" class="big">
            <div class="stat">
              <span class="stat__label">體重變化 · 自 {{ weightSince }}</span>
              <span class="display-number">{{ weightChange > 0 ? '+' : '−' }}{{ Math.abs(weightChange).toFixed(1) }}<small>kg</small></span>
            </div>
          </div>
          <div v-if="firstGoal" class="gp">
            <div class="caption">
              <span>目標：{{ getGoalText(firstGoal.goal_type) }} · {{ firstGoal.status === 'IN_PROGRESS' ? '進行中' : '已達成' }}</span>
              <span v-if="firstGoal.target_date" class="num">{{ formatDate(firstGoal.target_date) }}</span>
            </div>
          </div>
        </section>

        <div class="qa3 rise" style="--i: 2">
          <a v-if="student.phone" class="qb" :href="`tel:${student.phone}`"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" /></svg>電話</a>
          <a v-if="student.email" class="qb" :href="`mailto:${student.email}`"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6" /></svg>郵件</a>
          <button class="qb" @click="showNoteForm = true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>筆記</button>
        </div>

        <section class="card info rise" style="--i: 3">
          <div><small>電話</small><b>{{ student.phone || '-' }}</b></div>
          <div><small>入會日期</small><b>{{ formatDate(student.join_date) }}</b></div>
          <div class="info__wide"><small>Email</small><b>{{ student.email || '-' }}</b></div>
          <div><small>指派日期</small><b>{{ formatDate(student.assigned_at) }}</b></div>
        </section>

        <details class="card card-pad pt-book">
          <summary>安排教練課</summary>
          <form @submit.prevent="bookPt">
            <label>上課日期<input v-model="ptDate" class="input" type="date" :min="taipeiDate.format(new Date())" :disabled="ptSaving" required></label>
            <p v-if="slotsBusy" role="status">載入時段中…</p>
            <p v-else-if="slotsError" role="alert">時段載入失敗。 <button type="button" class="btn btn-secondary" @click="loadSlots()">重試</button></p>
            <p v-else-if="ptDate && !slots.length">當天沒有可預約時段。</p>
            <template v-if="slots.length">
              <label>開始時間<select v-model="ptStart" class="input" required :disabled="ptSaving">
                <option value="">選擇時段</option><option v-for="slot in slots" :key="slot.startTime" :value="slot.startTime">{{ slot.startTime }} · {{ slot.branchName }}</option>
              </select></label>
              <label v-if="ptStart && branches.length > 1">上課分店
                <select v-model="ptBranch" aria-label="上課分店" class="input" required :disabled="ptSaving">
                  <option v-for="branch in branches" :key="branch.id" :value="branch.id">{{ branch.name }}</option>
                </select>
              </label>
              <label>上課人數
                <select v-model.number="ptSize" aria-label="上課人數" class="input" :disabled="ptSaving">
                  <option v-for="(label, index) in ptSizeLabels" :key="label" :value="index + 1">{{ index ? '小班課・' : '' }}{{ label }}</option>
                </select>
              </label>
              <PtPartners v-if="ptSize > 1" v-model="ptPartners" :size="ptSize" :exclude="[student.id]" :disabled="ptSaving" />
              <fieldset class="pt-repeat-group">
                <legend>重複</legend>
                <div class="pt-repeat-radios">
                  <label><input v-model="ptRepeat" type="radio" value="single" :disabled="ptSaving"> 只排這堂</label>
                  <label><input v-model="ptRepeat" type="radio" value="recurring" :disabled="ptSaving"> 每週同一時段</label>
                </div>
              </fieldset>
              <label>扣堂合約<select v-model="ptContract" class="input" :disabled="ptSaving">
                <option value="">自動選擇</option>
                <option v-for="c in ptContracts" :key="c.id" :value="c.id">{{ c.plan_name }} · {{ c.contract_no }} · 剩 {{ c.remaining_counts }} 堂{{ c.reserved_counts != null ? `，已排 ${c.reserved_counts} 堂` : '' }}</option>
              </select></label>
              <RecurringPtPreview
                v-if="ptRepeat === 'recurring' && ptStart"
                :request="{ memberId: student.id, startTime: ptStart, ...ptOptions }"
                :first-date="ptDate"
                :disabled="ptSaving"
                @booked="onRecurringBooked"
              />
              <button v-else class="btn btn-primary" :disabled="!ptStart || ptSaving">{{ ptSaving ? '處理中…' : '確認代訂' }}</button>
            </template>
          </form>
        </details>
      </div>

      <div class="main">
        <div class="segmented seg-lg rise" style="--i: 4">
          <button v-for="tab in tabs" :key="tab.key" :aria-pressed="activeTab === tab.key" @click="activeTab = tab.key">
            {{ tab.label }}
          </button>
        </div>

        <div v-if="activeTab === 'contracts'" class="tab-content">
          <div v-for="(contract, index) in student.contracts" :key="contract.id" class="card card-pad item rise" :style="{ '--i': index }">
            <div class="item__head">
              <div class="item__main">
                <p class="item__title">{{ contract.plan_name }}</p>
                <p class="item__sub">{{ contract.contract_no }}</p>
              </div>
              <span class="badge badge--dot" :class="badgeOf(getContractStatusClass(contract.status))">{{ getContractStatusText(contract.status) }}</span>
            </div>
            <p class="item__sub">{{ contract.plan_type === 'COUNT_BASED' ? '可退費期間 ' : '' }}{{ formatDate(contract.start_date) }} ~ {{ formatDate(contract.end_date) }}</p>
            <p v-if="contract.plan_type === 'COUNT_BASED'" class="item__strong">剩餘 {{ contract.remaining_counts }} 堂</p>
          </div>
          <p v-if="student.contracts.length === 0" class="muted">沒有有效合約</p>
        </div>

        <div v-if="activeTab === 'goals'" class="tab-content">
          <div v-for="(goal, index) in student.goals" :key="goal.id" class="card card-pad item rise" :style="{ '--i': index }">
            <div class="item__head">
              <p class="item__title">{{ getGoalText(goal.goal_type) }}</p>
              <span class="badge badge--dot" :class="goal.status === 'IN_PROGRESS' ? 'badge-accent' : 'badge-success'">
                {{ goal.status === 'IN_PROGRESS' ? '進行中' : '已達成' }}
              </span>
            </div>
            <p class="item__sub">開始：{{ formatDate(goal.start_date) }}</p>
            <p v-if="goal.target_date" class="item__sub">目標：{{ formatDate(goal.target_date) }}</p>
          </div>
          <p v-if="student.goals.length === 0" class="muted">尚未設定目標</p>
        </div>

        <div v-if="activeTab === 'measurements'" class="tab-content">
          <template v-if="latest">
            <div class="sec"><h2>最新數據</h2><span class="caption">{{ formatDate(latest.date) }} · {{ latest.source }}</span></div>
            <div class="m4">
              <div v-for="metric in latestMetrics" :key="metric.label" class="card">
                <span class="caption">{{ metric.label }}</span>
                <span class="metric">{{ metric.value ?? '-' }}<small v-if="metric.value != null">{{ metric.unit }}</small></span>
                <span v-if="metric.diff" class="delta" :class="metric.diff < 0 ? 'delta--up' : 'delta--down'">
                  {{ metric.diff < 0 ? '↓' : '↑' }} {{ Math.abs(metric.diff).toFixed(1) }}{{ metric.unit }}
                </span>
              </div>
            </div>
            <section v-if="trend" class="card trend">
              <div class="stat__label"><span>體重走勢</span></div>
              <svg viewBox="0 0 300 80" fill="none" preserveAspectRatio="none" aria-hidden="true">
                <path :d="trend.area" fill="currentColor" opacity="0.12" />
                <path :d="trend.line" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <div class="lbl"><span v-for="pt in trend.labels" :key="pt">{{ pt }}</span></div>
            </section>
            <div class="sec"><h2>歷史紀錄</h2><span class="caption">體重 · 體脂 · 肌肉 · BMI</span></div>
            <div class="list rec">
              <div v-for="m in sortedMeasurements" :key="m.id" class="list-row">
                <div class="d"><b>{{ formatDate(m.date) }}</b><span>{{ m.source }}</span></div>
                <div class="v">
                  <span>{{ m.weight ?? '-' }}</span><span>{{ m.body_fat ?? '-' }}</span><span>{{ m.muscle_mass ?? '-' }}</span><span>{{ m.bmi ?? '-' }}</span>
                </div>
              </div>
            </div>
          </template>
          <p v-else class="muted">尚無身體數據記錄</p>
        </div>

        <div v-if="activeTab === 'notes'" class="tab-content">
          <button class="btn btn-secondary btn-block add-note" @click="showNoteForm = true">新增筆記</button>
          <div v-for="(note, index) in student.notes" :key="noteKeys[note.id] ?? note.id" class="card card-pad item rise" :style="{ '--i': index }">
            <div class="item__head">
              <span class="badge" :class="badgeOf(getNoteTypeColor(note.note_type))">{{ getNoteTypeText(note.note_type) }}</span>
              <span class="item__sub">{{ formatDate(note.created_at) }}</span>
            </div>
            <p class="note-text">{{ note.content }}</p>
          </div>
          <p v-if="student.notes.length === 0" class="muted">尚無筆記</p>
        </div>

        <div v-if="activeTab === 'history'" class="tab-content">
          <div v-for="(cls, index) in student.class_history" :key="cls.id" class="card card-pad item rise" :style="{ '--i': index }">
            <div class="item__head">
              <div class="item__main">
                <p class="item__title">{{ formatDateTime(cls.scheduled_at) }}</p>
                <p class="item__sub">{{ cls.type === 'PT' ? '教練課' : '團課' }} · {{ Number(cls.duration_minutes) }} 分鐘</p>
              </div>
              <span class="badge badge--dot" :class="badgeOf(getClassStatusClass(cls.status))">{{ getClassStatusText(cls.status) }}</span>
            </div>
            <p v-if="cls.main_content?.text" class="note-text">{{ cls.main_content.text }}</p>
            <p v-if="cls.coach_notes" class="note-text">{{ cls.coach_notes }}</p>
            <p v-if="cls.next_plan" class="note-text">下次計畫：{{ cls.next_plan }}</p>
          </div>
          <p v-if="student.class_history.length === 0" class="muted">尚無課程記錄</p>
        </div>
      </div>
    </div>

    <Transition name="sheet">
      <div v-if="showNoteForm" class="sheet-overlay" @click="showNoteForm = false">
        <div class="sheet" @click.stop>
          <h3 class="sheet-title">新增學員筆記</h3>
          <form @submit.prevent="handleCreateNote">
            <div class="field">
              <span class="field__label">筆記類型</span>
              <div class="chips wrap">
                <button
                  v-for="type in noteTypes"
                  :key="type.value"
                  type="button"
                  class="chip"
                  :aria-pressed="noteForm.note_type === type.value"
                  @click="noteForm.note_type = type.value"
                >
                  {{ type.label }}
                </button>
              </div>
            </div>
            <div class="field" style="margin-top: 16px">
              <label class="field__label" for="note-content">內容</label>
              <textarea id="note-content" v-model.trim="noteForm.content" class="textarea" rows="4" placeholder="輸入筆記內容..." required />
            </div>
            <div class="sheet-actions">
              <button type="button" class="btn btn-secondary btn-xl" @click="showNoteForm = false">取消</button>
              <button type="submit" class="btn btn-primary btn-xl">儲存</button>
            </div>
          </form>
        </div>
      </div>
    </Transition>
  </div>
</template>

<script lang="ts">
const studentDateFormatter = new Intl.DateTimeFormat('zh-TW')
const studentDateTimeFormatter = new Intl.DateTimeFormat('zh-TW', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

const STUDENT_GOAL_TEXTS: Record<string, string> = {
  WEIGHT_LOSS: '減重',
  MUSCLE_GAIN: '增肌',
  BODY_SHAPE: '體態雕塑',
  HEALTH: '健康維持',
  OTHER: '其他',
}

const STUDENT_CONTRACT_STATUS_CLASSES: Record<string, string> = {
  ACTIVE: 'green',
  PAUSED: 'yellow',
  EXPIRED: 'gray',
}

const STUDENT_CONTRACT_STATUS_TEXTS: Record<string, string> = {
  ACTIVE: '有效',
  PAUSED: '暫停',
  EXPIRED: '已過期',
  TERMINATED: '已終止',
}

const STUDENT_CLASS_STATUS_CLASSES: Record<string, string> = {
  BOOKED: 'blue',
  COMPLETED: 'green',
  MEMBER_CANCELLED: 'gray',
  COACH_CANCELLED: 'gray',
  NO_SHOW: 'red',
  // group-class bookings share this list and use their own status names
  CONFIRMED: 'blue',
  WAITLIST: 'gray',
  CANCELLED: 'gray',
  ATTENDED: 'green',
}

const STUDENT_CLASS_STATUS_TEXTS: Record<string, string> = {
  BOOKED: '已預約',
  COMPLETED: '已完成',
  MEMBER_CANCELLED: '學員取消',
  COACH_CANCELLED: '教練取消',
  NO_SHOW: '未到',
  CONFIRMED: '已預約',
  WAITLIST: '候補中',
  CANCELLED: '已取消',
  ATTENDED: '已出席',
}

const STUDENT_TABS = [
  { key: 'contracts', label: '合約' },
  { key: 'goals', label: '目標' },
  { key: 'measurements', label: '數據' },
  { key: 'notes', label: '筆記' },
  { key: 'history', label: '歷史' },
]

</script>

<script setup lang="ts">
import PtPartners from '~/components/PtPartners.vue'
import { ptSizeLabels } from '~/utils/ptLessons'
import RecurringPtPreview from '~/components/RecurringPtPreview.vue'
import { useCoachPt, type TeachingBranch } from '~/composables/useCoachPt'
import { taipeiDate } from '@gym-nexus/shared/utils'
import { STUDENT_NOTE_TYPES, type StudentNote } from '~/types/coach'
definePageMeta({
  middleware: 'auth',
})

const route = useRoute()
const router = useRouter()
const { success, error: showError } = useToast()
const { detailError, getStudent, createNote } = useStudents()

const loading = ref(true)
const student = ref<Awaited<ReturnType<typeof getStudent>>>(null)

const training = useCoachPt()
const ptDate = ref('')
const ptStart = ref('')
const ptContract = ref('')
const ptRepeat = ref<'single' | 'recurring'>('single')
const ptSaving = ref(false)
const slotsBusy = ref(false)
const slotsError = ref(false)
const slots = ref<Awaited<ReturnType<typeof training.slots>>>([])
const branches = ref<TeachingBranch[]>([])
const ptBranch = ref('')
const ptSize = ref(1)
const ptPartners = ref<string[]>([])
watch(ptSize, size => { ptPartners.value = ptPartners.value.slice(0, size - 1) })
const ptOptions = computed(() => ({
  branchId: ptBranch.value || undefined,
  ...(ptContract.value && { contractId: ptContract.value }),
  ...(ptSize.value > 1 && { groupSize: ptSize.value, partnerIds: ptPartners.value }),
}))
watch(ptStart, start => { ptBranch.value = slots.value.find(slot => slot.startTime === start)?.branchId ?? '' })
const ptContracts = computed(() => student.value?.contracts.filter(c => c.status === 'ACTIVE' && c.plan_type === 'COUNT_BASED' &&
  c.start_date <= ptDate.value && (c.remaining_counts ?? 0) > 0))
let slotRequest = 0
// `keep`: a reload for the same date leaves the form and the choices on screen.
async function loadSlots(keep = false) {
  const revision = ++slotRequest
  if (!keep) {
    ptStart.value = ''
    ptContract.value = ''
    slots.value = []
    slotsBusy.value = !!ptDate.value
  }
  slotsError.value = false
  if (!ptDate.value) return
  try {
    const [result, hours] = await Promise.all([training.slots(ptDate.value), training.availability()])
    if (revision === slotRequest) {
      branches.value = hours.branches
      slots.value = result
      if (!result.some(slot => slot.startTime === ptStart.value)) ptStart.value = ''
    }
  } catch { if (revision === slotRequest) slotsError.value = true }
  finally { if (revision === slotRequest) slotsBusy.value = false }
}
watch(ptDate, () => loadSlots())
async function bookPt() {
  if (!student.value || !ptStart.value || ptSaving.value || ptRepeat.value !== 'single') return
  ptSaving.value = true
  try {
    await training.book({ memberId: student.value.id, sessionDate: ptDate.value, startTime: ptStart.value, ...ptOptions.value })
    ptSize.value = 1
    ptStart.value = ''
    ptContract.value = ''
    success('已安排教練課並通知學員')
    void loadDetails()
  } catch (e) { showError((e as { data?: { error?: string } }).data?.error || '代訂失敗，請重試。') }
  finally { ptSaving.value = false; void loadSlots(true) }
}
async function onRecurringBooked() {
  ptSize.value = 1
  ptRepeat.value = 'single'
  await Promise.all([loadDetails(), loadSlots()])
}

const tabs = STUDENT_TABS
const activeTab = ref('contracts')

const BADGE_BY_COLOR: Record<string, string> = { blue: 'badge-accent', green: 'badge-success', red: 'badge-error', purple: 'badge-purple', yellow: 'badge-warning', gray: '' }
const badgeOf = (color: string) => BADGE_BY_COLOR[color] ?? ''

// Presentational derivations from the already-loaded measurements
const sortedMeasurements = computed(() => [...(student.value?.measurements ?? [])].sort((a, b) => b.date.localeCompare(a.date)))
const latest = computed(() => sortedMeasurements.value[0])
const latestMetrics = computed(() => {
  const [cur, prev] = sortedMeasurements.value
  if (!cur) return []
  const row = (label: string, unit: string, key: 'weight' | 'body_fat' | 'muscle_mass' | 'bmi') => ({
    label,
    unit,
    value: cur[key],
    diff: cur[key] != null && prev?.[key] != null ? Number(cur[key]) - Number(prev[key]) : 0,
  })
  return [row('體重', 'kg', 'weight'), row('體脂', '%', 'body_fat'), row('肌肉量', 'kg', 'muscle_mass'), row('BMI', '', 'bmi')]
})
const firstGoal = computed(() => student.value?.goals[0])
const weights = computed(() => sortedMeasurements.value.filter(m => m.weight != null).reverse())
const weightChange = computed(() => (weights.value.length > 1 ? Number(weights.value.at(-1)?.weight) - Number(weights.value[0]?.weight) : null))
const weightSince = computed(() => (weights.value[0] ? formatDate(weights.value[0].date) : ''))
const trend = computed(() => {
  const pts = weights.value.slice(-6)
  if (pts.length < 2) return null
  const vals = pts.map(m => Number(m.weight))
  const min = Math.min(...vals)
  const span = Math.max(...vals) - min || 1
  const xy = vals.map((v, i) => `${6 + (i * 288) / (vals.length - 1)} ${72 - ((v - min) / span) * 62}`)
  const line = `M${xy.join(' L')}`
  return { line, area: `${line} L294 80 L6 80Z`, labels: pts.map(m => `${formatDate(m.date)} · ${m.weight}`) }
})

const noteTypes = Object.entries(STUDENT_NOTE_TYPES).map(([value, entry]) => ({ value: value as StudentNote['note_type'], ...entry }))

const showNoteForm = ref(false)
const noteForm = ref<{ note_type: StudentNote['note_type']; content: string }>({
  note_type: 'PROGRESS',
  content: '',
})

const formatDate = (dateStr?: string) => {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '-'
  return studentDateFormatter.format(d)
}

const formatDateTime = (dateStr: string) => {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '-'
  return studentDateTimeFormatter.format(d)
}

const getGoalText = (goalType: string) => {
  return STUDENT_GOAL_TEXTS[goalType] || goalType
}

const getContractStatusClass = (status: string) => {
  return STUDENT_CONTRACT_STATUS_CLASSES[status] || 'gray'
}

const getContractStatusText = (status: string) => {
  return STUDENT_CONTRACT_STATUS_TEXTS[status] || status
}

const getClassStatusClass = (status: string) => {
  return STUDENT_CLASS_STATUS_CLASSES[status] || 'gray'
}

const getClassStatusText = (status: string) => {
  return STUDENT_CLASS_STATUS_TEXTS[status] || status
}

const getNoteTypeColor = (type: StudentNote['note_type']) => STUDENT_NOTE_TYPES[type]?.color || 'gray'
const getNoteTypeText = (type: StudentNote['note_type']) => STUDENT_NOTE_TYPES[type]?.label || type

// Notes written here: a reload that was sent before the save must not drop them.
let added: StudentNote[] = []
// Server id to the temporary one, so the card is not rebuilt when the save returns.
const noteKeys = ref<Record<string, string>>({})
const handleCreateNote = async () => {
  const current = student.value
  const draft = { ...noteForm.value }
  if (!current || !draft.content) return
  const tempId = `temp-${Date.now()}`
  const note = reactive<StudentNote>({ ...draft, id: tempId, is_private: true, created_at: new Date().toISOString() })
  added.unshift(note)
  current.notes.unshift(note)
  showNoteForm.value = false
  noteForm.value = { note_type: 'PROGRESS', content: '' }
  const result = await createNote(route.params.id as string, draft)

  if (result.success) {
    success('筆記已新增')
    if (result.data) noteKeys.value[result.data.id] = tempId
    Object.assign(note, result.data)
    return
  }
  added = added.filter(item => item.id !== tempId)
  if (student.value) student.value.notes = student.value.notes.filter(item => item.id !== tempId)
  showError(result.message || '新增筆記失敗')
  // Text typed for another note meanwhile stays, below the one that failed.
  noteForm.value = { note_type: draft.note_type, content: [draft.content, noteForm.value.content].filter(Boolean).join('\n\n') }
  showNoteForm.value = true
}

let detailRead = 0
async function loadDetails() {
  const read = ++detailRead
  loading.value = true
  try {
    const result = await getStudent(route.params.id as string)
    // A failed reload keeps the record on screen.
    if (read !== detailRead || !result) return
    const missing = added.filter(note => !result.notes?.some(row => row.id === note.id))
    if (missing.length) result.notes = [...missing, ...result.notes]
    student.value = result
  } finally {
    if (read === detailRead) loading.value = false
  }
}

onMounted(loadDetails)
</script>

<style scoped>
.pt-book { margin: 16px 0; }
@media (min-width: 1024px) {
  .page--mobile.detail-page { max-width: 1120px; }
  .detail { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: 16px; align-items: start; }
  .side { grid-column: 2; grid-row: 1; }
  .main { grid-column: 1; grid-row: 1; }
  .seg-lg { margin-top: 0 !important; }
  .main .m4 { grid-template-columns: repeat(4, 1fr); }
}
.pt-book summary { font-weight: 600; cursor: pointer; }
.pt-book form, .pt-book label { display: grid; min-width: 0; grid-template-columns: minmax(0, 1fr); gap: 8px; margin-top: 12px; }
.back { display: inline-flex; align-items: center; gap: 2px; height: 44px; margin: 4px 0 0 -10px; padding: 0 14px 0 6px; border: 0; background: none; color: var(--color-accent); font: 600 16px/1 var(--font-body); cursor: pointer; }
.state-box { display: flex; justify-content: center; padding: 80px 20px; }
.muted { padding: 24px 0; text-align: center; color: var(--color-text-secondary); }

.hero { display: flex; flex-direction: column; gap: 18px; padding: 22px; }
.who { display: flex; align-items: center; gap: 14px; }
.who__name { flex: 1; min-width: 0; }
.who h1 { font-size: 24px; font-weight: 700; color: #fff; line-height: 1.2; }
.who p { font-size: var(--fs-callout); color: rgba(245, 245, 247, 0.7); font-variant-numeric: tabular-nums; }
.badge-ink { background: rgba(10, 132, 255, 0.28); color: #bcdcff; }
.big .display-number { font-size: 64px; }
.big .display-number small { font-size: 22px; }
.gp .caption { display: flex; justify-content: space-between; }

.qa3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 12px; }
.qb { min-height: 72px; border: 0; border-radius: var(--radius-xl); background: var(--color-bg-primary); box-shadow: var(--shadow-sm); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; font: 600 13px/1 var(--font-body); color: var(--color-text-primary); text-decoration: none; cursor: pointer; }
.qb svg { color: var(--color-accent); }

.info { display: grid; grid-template-columns: 1fr 1fr; gap: 16px 12px; margin-top: 12px; padding: 18px 20px; }
.info small { display: block; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.info b { font-size: var(--fs-body); font-weight: 600; word-break: break-all; }
.info__wide { grid-column: 1 / -1; }

.seg-lg { display: flex; width: 100%; margin: 20px 0 16px; }
.seg-lg button { flex: 1; height: 44px; padding: 0 4px; font-size: var(--fs-callout); }

.tab-content { display: flex; flex-direction: column; gap: 12px; }
.item { display: flex; flex-direction: column; gap: 4px; }
.item p { margin: 0; }
.item__head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.item__main { min-width: 0; }
.item__title { font-size: var(--fs-title-3); font-weight: 600; }
.item__sub { font-size: var(--fs-footnote); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.item__strong { font-size: var(--fs-callout); font-weight: 600; color: var(--color-accent); }
.note-text { font-size: var(--fs-body); line-height: 1.5; white-space: pre-wrap; }
.add-note { height: 48px; }

.m4 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.m4 .card { padding: 16px; }
.m4 .metric { font-size: 30px; font-weight: 700; margin: 6px 0 8px; display: block; font-variant-numeric: tabular-nums; }
.m4 .metric small { font-size: var(--fs-callout); font-weight: 600; color: var(--color-text-secondary); margin-left: 2px; }
.trend { padding: 18px 20px; }
.trend svg { width: 100%; height: 80px; margin-top: 10px; color: var(--color-accent); }
.trend .lbl { display: flex; justify-content: space-between; font-size: var(--fs-caption); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.rec .list-row { min-height: 76px; padding: 12px 16px; --divider-inset: 16px; }
.rec .d { width: 76px; flex-shrink: 0; font-variant-numeric: tabular-nums; }
.rec .d b { display: block; font-size: var(--fs-body); }
.rec .d span { font-size: var(--fs-caption); color: var(--color-text-secondary); }
.rec .v { flex: 1; display: grid; grid-template-columns: repeat(4, 1fr); text-align: right; font-size: var(--fs-callout); font-weight: 600; font-variant-numeric: tabular-nums; }

.chips.wrap { flex-wrap: wrap; overflow: visible; }
.chip { height: 44px; }
.sheet-overlay { position: fixed; inset: 0; z-index: 210; background: rgba(0, 0, 0, 0.4); display: flex; align-items: flex-end; }
.sheet { width: 100%; max-height: 85vh; overflow-y: auto; padding-bottom: calc(24px + env(safe-area-inset-bottom)); }
.sheet-title { font-size: var(--fs-title-2); font-weight: 700; margin-bottom: 16px; }
.sheet-actions { display: flex; gap: 10px; margin-top: 20px; }
.sheet-actions .btn { flex: 1; }
.sheet-enter-active, .sheet-leave-active { transition: opacity var(--duration-normal) var(--ease-out); }
.sheet-enter-active .sheet, .sheet-leave-active .sheet { transition: transform var(--duration-normal) var(--ease-out); }
.sheet-enter-from, .sheet-leave-to { opacity: 0; }
.sheet-enter-from .sheet, .sheet-leave-to .sheet { transform: translateY(100%); }
.pt-repeat-group { border: 0; padding: 0; margin: 0; display: grid; gap: 6px; }
.pt-repeat-group legend { padding: 0; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.pt-repeat-radios { display: flex; flex-wrap: wrap; gap: 0 20px; }
.pt-repeat-radios label { display: flex; align-items: center; gap: 8px; min-height: 44px; margin-top: 0; cursor: pointer; }
</style>
