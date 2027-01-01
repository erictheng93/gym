<script setup lang="ts">
import { toLocalDateString } from '@gym-nexus/shared/utils'
import { MESSAGES } from '~/constants'
import type { ShiftSchedule, EmployeeShift, Employee } from '~/types/schema'
import { useShiftSchedules } from '~/composables/hr'
import type { BranchEmployee } from '~/composables/hr/useShiftSchedules'
import { apiErrorMessage } from '~/utils/api-error'

definePageMeta({
  middleware: 'auth'
})

const {
  shiftSchedules,
  isShiftLoading,
  fetchShiftSchedules,
  createShiftSchedule,
  updateShiftSchedule,
  deleteShiftSchedule,
  fetchShiftEmployees,
  fetchBranchEmployees,
  batchAssignShift,
  removeEmployeeShift
} = useShiftSchedules()
const { branches, fetchBranches } = useBranches()

const selectedBranch = ref('')
const showModal = ref(false)
const isEditing = ref(false)
const isSubmitting = ref(false)
const showDeleteModal = ref(false)
const scheduleToDelete = ref<ShiftSchedule | null>(null)

// Employee Assignment
const showAssignModal = ref(false)
const assigningSchedule = ref<ShiftSchedule | null>(null)
const assignedEmployees = ref<EmployeeShift[]>([])
const availableEmployees = ref<BranchEmployee[]>([])
const selectedEmployees = ref<string[]>([])
const assignEffectiveDate = ref('')
// Writes in flight, so a row is not written twice and a reload of the dialog does not undo them
const savingIds = ref(new Set<string>())
const deletingIds = ref(new Set<string>())
const pendingAssignments = ref<EmployeeShift[]>([])
const removingAssignments = ref<EmployeeShift[]>([])
const isLoadingEmployees = ref(false)

const form = reactive({
  id: '',
  name: '',
  branch_id: '',
  start_time: '09:00',
  end_time: '18:00',
  break_start: '12:00',
  break_end: '13:00',
  grace_period_minutes: 15,
  early_leave_minutes: 15,
  overtime_start_after: '18:30',
  is_default: false,
  applicable_days: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'] as string[]
})

// Values are the backend's applicable_days enum (routes/shift-schedules.ts)
const weekdays = [
  { value: 'MONDAY', label: '一' },
  { value: 'TUESDAY', label: '二' },
  { value: 'WEDNESDAY', label: '三' },
  { value: 'THURSDAY', label: '四' },
  { value: 'FRIDAY', label: '五' },
  { value: 'SATURDAY', label: '六' },
  { value: 'SUNDAY', label: '日' }
] as const

const WEEKDAY_LABEL_MAP: Record<string, string> = Object.fromEntries(weekdays.map(d => [d.value, d.label]))

onMounted(async () => {
  await Promise.all([fetchShiftSchedules(), fetchBranches()])
})

watch(selectedBranch, () => {
  fetchShiftSchedules(selectedBranch.value || undefined)
})

const filteredSchedules = computed(() => {
  if (!selectedBranch.value) return shiftSchedules.value
  return shiftSchedules.value.filter(s => s.branch_id === selectedBranch.value)
})

const resetForm = () => {
  form.id = ''
  form.name = ''
  form.branch_id = branches.value[0]?.id || ''
  form.start_time = '09:00'
  form.end_time = '18:00'
  form.break_start = '12:00'
  form.break_end = '13:00'
  form.grace_period_minutes = 15
  form.early_leave_minutes = 15
  form.overtime_start_after = '18:30'
  form.is_default = false
  form.applicable_days = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY']
}

const openCreateModal = () => {
  isEditing.value = false
  resetForm()
  showModal.value = true
}

const openEditModal = (schedule: ShiftSchedule) => {
  if (savingIds.value.has(schedule.id)) return
  isEditing.value = true
  form.id = schedule.id
  form.name = schedule.name
  form.branch_id = schedule.branch_id
  form.start_time = schedule.start_time
  form.end_time = schedule.end_time
  form.break_start = schedule.break_start || ''
  form.break_end = schedule.break_end || ''
  form.grace_period_minutes = schedule.grace_period_minutes
  form.early_leave_minutes = schedule.early_leave_minutes
  form.overtime_start_after = schedule.overtime_start_after || ''
  form.is_default = schedule.is_default
  form.applicable_days = [...(schedule.applicable_days || [])]
  showModal.value = true
}

const reloadSchedules = () => fetchShiftSchedules(selectedBranch.value || undefined)
const findSchedule = (id: string) => shiftSchedules.value.find(s => s.id === id)
const withBranchName = <T extends { branch_id?: string }>(row: T) => {
  const branch = branches.value.find(b => b.id === row.branch_id)
  return branch ? { ...row, branch: { name: branch.name } as ShiftSchedule['branch'] } : row
}

// Optimistic: the row changes and the dialog closes before the server answers
const saveEdit = async (id: string, data: Partial<ShiftSchedule>) => {
  if (savingIds.value.has(id)) return
  const typed = { ...form, applicable_days: [...form.applicable_days] }
  const row = findSchedule(id)
  const patch = withBranchName(data)
  const previous = row && Object.fromEntries(Object.keys(patch).map(key => [key, row[key as keyof ShiftSchedule]]))
  if (row) Object.assign(row, patch)
  savingIds.value.add(id)
  showModal.value = false

  try {
    await updateShiftSchedule(id, data)
    // a reload that answered during the write may have put the old values back
    const current = findSchedule(id)
    if (current) Object.assign(current, patch)
    useToast().success(MESSAGES.SUCCESS.SCHEDULE_UPDATED)
    void reloadSchedules()
  } catch (error) {
    console.error('Failed to save shift schedule:', error)
    const current = findSchedule(id)
    if (current && previous) Object.assign(current, previous)
    if (!showModal.value) {
      Object.assign(form, typed)
      isEditing.value = true
      showModal.value = true
    }
    useToast().error(apiErrorMessage(error, MESSAGES.ERRORS.SCHEDULE_UPDATE_FAILED))
  } finally {
    savingIds.value.delete(id)
  }
}

const handleSubmit = async () => {
  if (!form.name || !form.branch_id) return

  const data = {
    name: form.name,
    branch_id: form.branch_id,
    start_time: form.start_time,
    end_time: form.end_time,
    break_start: form.break_start || null,
    break_end: form.break_end || null,
    grace_period_minutes: form.grace_period_minutes,
    early_leave_minutes: form.early_leave_minutes,
    overtime_start_after: form.overtime_start_after || null,
    is_default: form.is_default,
    applicable_days: [...form.applicable_days]
  }

  if (isEditing.value) return saveEdit(form.id, data)
  if (isSubmitting.value) return

  isSubmitting.value = true
  try {
    const created = await createShiftSchedule(data)
    shiftSchedules.value = [...shiftSchedules.value.filter(s => s.id !== created.id), { ...withBranchName(created), employee_count: 0 }]
    showModal.value = false
    useToast().success(MESSAGES.SUCCESS.SCHEDULE_CREATED)
    void reloadSchedules()
  } catch (error) {
    console.error('Failed to save shift schedule:', error)
    useToast().error(apiErrorMessage(error, MESSAGES.ERRORS.SCHEDULE_CREATE_FAILED))
  } finally {
    isSubmitting.value = false
  }
}

const confirmDelete = (schedule: ShiftSchedule) => {
  scheduleToDelete.value = schedule
  showDeleteModal.value = true
}

const handleDelete = async () => {
  const id = scheduleToDelete.value?.id
  if (!id || deletingIds.value.has(id)) return

  deletingIds.value.add(id)
  try {
    await deleteShiftSchedule(id)
    shiftSchedules.value = shiftSchedules.value.filter(s => s.id !== id)
    useToast().success(MESSAGES.SUCCESS.SCHEDULE_DELETED)
    if (scheduleToDelete.value?.id === id) {
      showDeleteModal.value = false
      scheduleToDelete.value = null
    }
    void reloadSchedules()
  } catch (error) {
    console.error('Failed to delete shift schedule:', error)
    useToast().error(apiErrorMessage(error, MESSAGES.ERRORS.SCHEDULE_DELETE_FAILED))
  } finally {
    deletingIds.value.delete(id)
  }
}

const formatTime = (time: string) => {
  return time?.substring(0, 5) || '—'
}

const getDayLabels = (days: string[]) => {
  if (!days || days.length === 0) return '—'
  if (days.length === 7) return '每天'
  if (days.length === 5 && !days.includes('SATURDAY') && !days.includes('SUNDAY')) return '週一至週五'
  return days.map(d => WEEKDAY_LABEL_MAP[d]).filter(Boolean).join('、')
}

// ── Timetable (06:00–24:00), derived from the existing start/end/break fields ──
const TT_START = 6 * 60
const TT_SPAN = 18 * 60
const axisHours = Array.from({ length: 10 }, (_, i) => 6 + i * 2)
const PASTELS = ['sky', 'peach', 'lavender', 'mint'] as const

const toMinutes = (time?: string | null) => {
  if (!time) return null
  const [h = 0, m = 0] = time.split(':').map(Number)
  return h * 60 + m
}
const pct = (minutes: number) => Math.min(100, Math.max(0, ((minutes - TT_START) / TT_SPAN) * 100))

const nowMinutes = ref<number | null>(null)
onMounted(() => {
  const d = new Date()
  nowMinutes.value = d.getHours() * 60 + d.getMinutes()
})
const nowLeft = computed(() =>
  nowMinutes.value !== null && nowMinutes.value >= TT_START ? pct(nowMinutes.value) : null
)

const timetableRows = computed(() => filteredSchedules.value.map((s, i) => {
  const start = toMinutes(s.start_time) ?? TT_START
  let end = toMinutes(s.end_time) ?? start
  if (end <= start) end = TT_START + TT_SPAN // overnight shifts run to the end of the axis
  const left = pct(start)
  const width = Math.max(pct(end) - left, 2)
  const len = end - start || 1
  const bs = toMinutes(s.break_start)
  const be = toMinutes(s.break_end)
  const brk = bs !== null && be !== null && bs >= start && be > bs && be <= end
    ? { left: ((bs - start) / len) * 100, width: ((be - bs) / len) * 100 }
    : null
  return { schedule: s, pastel: PASTELS[i % PASTELS.length], left, width, brk }
}))

const shiftEmployeeCount = (s: ShiftSchedule) => s.employee_count

const toggleDay = (day: string) => {
  const index = form.applicable_days.indexOf(day)
  if (index > -1) {
    form.applicable_days.splice(index, 1)
  } else {
    form.applicable_days.push(day)
  }
}

// Employee Assignment Functions
const employeeIdOf = (es: EmployeeShift) => (es.employee as Employee | undefined)?.id
const isShowing = (scheduleId: string) => showAssignModal.value && assigningSchedule.value?.id === scheduleId

// The count covers only the assignments that are in effect today
const addToCount = (scheduleId: string, effectiveDate: string, delta: number) => {
  const row = findSchedule(scheduleId)
  if (row?.employee_count != null && effectiveDate <= toLocalDateString()) row.employee_count += delta
}

const openAssignModal = async (schedule: ShiftSchedule) => {
  assigningSchedule.value = schedule
  assignEffectiveDate.value = toLocalDateString()
  selectedEmployees.value = []
  assignedEmployees.value = []
  availableEmployees.value = []
  isLoadingEmployees.value = true
  showAssignModal.value = true

  try {
    const [assigned, available] = await Promise.all([
      fetchShiftEmployees(schedule.id),
      fetchBranchEmployees(schedule.branch_id)
    ])
    if (assigningSchedule.value?.id !== schedule.id) return
    const rows = assigned.filter(es => !removingAssignments.value.some(r => r.id === es.id))
    const waiting = pendingAssignments.value.filter(p =>
      p.shift_schedule_id === schedule.id && !rows.some(es => employeeIdOf(es) === employeeIdOf(p)))
    assignedEmployees.value = [...rows, ...waiting]
    availableEmployees.value = available
  } catch (error) {
    console.error('Failed to load employees:', error)
    useToast().error(apiErrorMessage(error, '載入員工失敗，請稍後再試'))
  } finally {
    if (assigningSchedule.value?.id === schedule.id) isLoadingEmployees.value = false
  }
}

const isEmployeeAssigned = (employeeId: string) => {
  return assignedEmployees.value.some(es => employeeIdOf(es) === employeeId)
    || removingAssignments.value.some(es => es.shift_schedule_id === assigningSchedule.value?.id && employeeIdOf(es) === employeeId)
}

const toggleEmployeeSelection = (employeeId: string) => {
  const index = selectedEmployees.value.indexOf(employeeId)
  if (index > -1) {
    selectedEmployees.value.splice(index, 1)
  } else {
    selectedEmployees.value.push(employeeId)
  }
}

// Optimistic: the people move to the assigned list before the server answers
const handleAssign = async () => {
  if (!assigningSchedule.value || selectedEmployees.value.length === 0) return

  const scheduleId = assigningSchedule.value.id
  const effectiveDate = assignEffectiveDate.value
  const employeeIds = [...selectedEmployees.value]
  const temps = employeeIds.map(id => ({
    id: `temp-${scheduleId}-${id}`,
    shift_schedule_id: scheduleId,
    effective_date: effectiveDate,
    employee: availableEmployees.value.find(e => e.id === id) ?? { id }
  }) as unknown as EmployeeShift)

  pendingAssignments.value = [...pendingAssignments.value, ...temps]
  assignedEmployees.value = [...assignedEmployees.value, ...temps]
  selectedEmployees.value = []
  addToCount(scheduleId, effectiveDate, employeeIds.length)

  let failedIds = employeeIds
  try {
    const result = await batchAssignShift({ employeeIds, shiftScheduleId: scheduleId, effectiveDate })
    failedIds = result.failedIds
    // the saved rows come back in the order of the ids that succeeded
    const saved = employeeIds.filter(id => !failedIds.includes(id))
    saved.forEach((employeeId, i) => {
      const at = assignedEmployees.value.findIndex(es => es.id === `temp-${scheduleId}-${employeeId}`)
      const row = result.assigned[i]
      if (at > -1 && row) assignedEmployees.value[at] = { ...assignedEmployees.value[at]!, id: row.id }
    })
    if (failedIds.length) {
      const reason = apiErrorMessage(result.error, MESSAGES.ERRORS.SCHEDULE_ASSIGN_FAILED)
      useToast().error(saved.length ? `已指派 ${saved.length} 位，${failedIds.length} 位失敗：${reason}` : reason)
    } else {
      useToast().success(MESSAGES.SUCCESS.SCHEDULE_ASSIGNED)
    }
    if (saved.length) void reloadSchedules()
  } catch (error) {
    console.error('Failed to assign employees:', error)
    useToast().error(apiErrorMessage(error, MESSAGES.ERRORS.SCHEDULE_ASSIGN_FAILED))
  } finally {
    pendingAssignments.value = pendingAssignments.value.filter(p => !temps.some(t => t.id === p.id))
    const failedRows = failedIds.map(id => `temp-${scheduleId}-${id}`)
    assignedEmployees.value = assignedEmployees.value.filter(es => !failedRows.includes(es.id))
    addToCount(scheduleId, effectiveDate, -failedIds.length)
    if (isShowing(scheduleId)) selectedEmployees.value = [...new Set([...selectedEmployees.value, ...failedIds])]
  }
}

// Optimistic: the person leaves the list before the server answers
const handleRemoveAssignment = async (employeeShift: EmployeeShift) => {
  const { confirm } = useConfirm()
  const confirmed = await confirm({
    title: '移除班表指派',
    message: '確定要移除此員工的班表指派嗎？',
    type: 'warning'
  })

  const index = assignedEmployees.value.findIndex(es => es.id === employeeShift.id)
  if (!confirmed || index === -1 || !assigningSchedule.value) return

  const scheduleId = assigningSchedule.value.id
  assignedEmployees.value = assignedEmployees.value.filter(es => es.id !== employeeShift.id)
  removingAssignments.value = [...removingAssignments.value, { ...employeeShift, shift_schedule_id: scheduleId }]
  addToCount(scheduleId, employeeShift.effective_date, -1)

  try {
    await removeEmployeeShift(employeeShift.id)
    useToast().success('班表指派已移除')
    void reloadSchedules()
  } catch (error) {
    console.error('Failed to remove assignment:', error)
    if (isShowing(scheduleId) && !assignedEmployees.value.some(es => es.id === employeeShift.id)) {
      assignedEmployees.value.splice(Math.min(index, assignedEmployees.value.length), 0, employeeShift)
    }
    addToCount(scheduleId, employeeShift.effective_date, 1)
    useToast().error(apiErrorMessage(error, '移除班表指派失敗，請稍後再試'))
  } finally {
    removingAssignments.value = removingAssignments.value.filter(es => es.id !== employeeShift.id)
  }
}

</script>

<template>
  <main class="page schedules-page">
    <!-- Header -->
    <header class="page-header rise">
      <div>
        <NuxtLink to="/hr" class="eyebrow back-link">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="m15 18-6-6 6-6" />
          </svg>
          人資管理
        </NuxtLink>
        <h1 class="page-header__title">班表管理</h1>
        <p class="page-header__subtitle">設定員工上下班時間與加班規則</p>
      </div>
      <div class="page-header__actions">
        <label class="field-inline">
          分店
          <select v-model="selectedBranch" class="select">
            <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
            <option v-for="branch in branches" :key="branch.id" :value="branch.id">
              {{ branch.name }}
            </option>
          </select>
        </label>
        <button class="btn btn-primary" @click="openCreateModal">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 12h14" /><path d="M12 5v14" />
          </svg>
          新增班表
        </button>
      </div>
    </header>

    <!-- Loading State -->
    <div v-if="isShiftLoading && filteredSchedules.length === 0" class="loading-state">
      <div class="loading-spinner-large" />
      <p class="caption mt-md">{{ MESSAGES.ACTIONS.LOADING }}</p>
    </div>

    <!-- Empty State -->
    <div v-else-if="filteredSchedules.length === 0" class="empty-state card">
      <div class="empty-state__art">
        <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <rect width="18" height="18" x="3" y="4" rx="2" ry="2" />
          <line x1="16" x2="16" y1="2" y2="6" />
          <line x1="8" x2="8" y1="2" y2="6" />
          <line x1="3" x2="21" y1="10" y2="10" />
        </svg>
      </div>
      <h3 class="empty-state__title">尚無班表</h3>
      <p class="empty-state__desc">建立班表以設定員工的工作時間</p>
      <button class="btn btn-primary" @click="openCreateModal">新增班表</button>
    </div>

    <template v-else>
      <!-- Day timetable -->
      <section class="card tt rise" :class="{ 'is-refreshing': isShiftLoading }" :aria-busy="isShiftLoading" style="--i: 1">
        <div class="tt__head">
          <h2 class="card__title">一日班次總覽</h2>
          <span class="caption">06:00 – 24:00 · 斜線為休息時間<template v-if="nowLeft !== null"> · 紅線為現在</template></span>
        </div>
        <div class="tt__scroll">
          <div class="tt__grid">
            <div />
            <div class="axis">
              <span v-for="(h, i) in axisHours" :key="h" :style="{ left: `${(i / 9) * 100}%` }">{{ String(h).padStart(2, '0') }}</span>
            </div>
            <div class="eyebrow tt__days-head">適用日</div>
            <div v-for="row in timetableRows" :key="row.schedule.id" class="tt__row">
              <div class="tt__name">
                <b>
                  {{ row.schedule.name }}
                  <span v-if="row.schedule.is_default" class="badge badge-accent">預設</span>
                </b>
                <small>
                  <!-- employee_count: only rendered when the list API returns it -->
                  <template v-if="shiftEmployeeCount(row.schedule) != null">{{ shiftEmployeeCount(row.schedule) }} 位員工 · </template>
                  {{ (row.schedule.branch as { name: string } | undefined)?.name }}
                </small>
              </div>
              <div class="track">
                <span v-if="nowLeft !== null" class="now" :style="{ left: `${nowLeft}%` }" />
                <div
                  class="block"
                  :style="{ left: `${row.left}%`, width: `${row.width}%`, background: `var(--pastel-${row.pastel})`, color: `var(--pastel-${row.pastel}-ink)` }"
                >
                  <b>{{ formatTime(row.schedule.start_time) }} – {{ formatTime(row.schedule.end_time) }}</b>
                  <span v-if="row.brk">休息 {{ formatTime(row.schedule.break_start!) }}–{{ formatTime(row.schedule.break_end!) }}</span>
                  <i v-if="row.brk" class="brk" :style="{ left: `${row.brk.left}%`, width: `${row.brk.width}%` }" />
                </div>
              </div>
              <div class="tt__days" :title="getDayLabels(row.schedule.applicable_days)">
                <span
                  v-for="day in weekdays"
                  :key="day.value"
                  class="dd"
                  :class="{ on: row.schedule.applicable_days?.includes(day.value) }"
                >{{ day.label }}</span>
              </div>
            </div>
          </div>
        </div>
        <div class="tt__foot"><span>共 {{ filteredSchedules.length }} 個班表</span></div>
      </section>

      <div class="section-header"><h2>班表設定</h2></div>
      <div class="bento" :class="{ 'is-refreshing': isShiftLoading }" :aria-busy="isShiftLoading">
        <section
          v-for="(row, index) in timetableRows"
          :key="row.schedule.id"
          class="card card-pad sc span-6 rise"
          :style="{ '--i': index + 2 }"
        >
          <div class="sc__top">
            <div class="sc__title">
              <h3>{{ row.schedule.name }}</h3>
              <span v-if="row.schedule.is_default" class="badge badge-accent">預設</span>
            </div>
            <div class="sc__acts schedule-actions">
              <button class="icon-btn icon-btn--sm primary" title="指派員工" aria-label="指派員工" @click="openAssignModal(row.schedule)">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <line x1="19" x2="19" y1="8" y2="14" />
                  <line x1="22" x2="16" y1="11" y2="11" />
                </svg>
              </button>
              <button class="icon-btn icon-btn--sm" title="編輯" aria-label="編輯" :disabled="savingIds.has(row.schedule.id)" @click="openEditModal(row.schedule)">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                </svg>
              </button>
              <button class="icon-btn icon-btn--sm danger" title="刪除" aria-label="刪除" :disabled="savingIds.has(row.schedule.id)" @click="confirmDelete(row.schedule)">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                </svg>
              </button>
            </div>
          </div>

          <div class="sc__time" :style="{ background: `var(--pastel-${row.pastel})`, color: `var(--pastel-${row.pastel}-ink)` }">
            <div><span>上班</span><b>{{ formatTime(row.schedule.start_time) }}</b></div>
            <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6" /></svg>
            <div class="sc__time-end"><span>下班</span><b>{{ formatTime(row.schedule.end_time) }}</b></div>
          </div>

          <dl class="dl">
            <div>
              <dt>休息時間</dt>
              <dd>
                {{ row.schedule.break_start && row.schedule.break_end
                  ? `${formatTime(row.schedule.break_start)} - ${formatTime(row.schedule.break_end)}`
                  : '無' }}
              </dd>
            </div>
            <div><dt>遲到寬限</dt><dd>{{ row.schedule.grace_period_minutes }} 分鐘</dd></div>
            <div><dt>早退寬限</dt><dd>{{ row.schedule.early_leave_minutes }} 分鐘</dd></div>
            <div><dt>加班起算</dt><dd>{{ row.schedule.overtime_start_after ? formatTime(row.schedule.overtime_start_after) : '不計' }}</dd></div>
            <div class="dl__wide"><dt>適用日</dt><dd>{{ getDayLabels(row.schedule.applicable_days) }}</dd></div>
          </dl>

          <div class="sc__foot">
            <span v-if="row.schedule.branch">
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              </svg>
              {{ (row.schedule.branch as { name: string }).name }}
            </span>
            <!-- employee_count: only rendered when the list API returns it -->
            <span v-if="shiftEmployeeCount(row.schedule) != null">{{ shiftEmployeeCount(row.schedule) }} 位員工</span>
          </div>
        </section>
      </div>
    </template>


    <!-- Create/Edit Modal -->
    <Teleport to="body">
      <div v-if="showModal" class="modal-overlay" @click.self="showModal = false">
        <div class="modal-content modal">
          <h3 class="modal-title">{{ isEditing ? '編輯班表' : '新增班表' }}</h3>

          <form @submit.prevent="handleSubmit">
            <div class="form-grid">
              <div class="input-group full-width">
                <label class="input-label">班表名稱</label>
                <input v-model="form.name" type="text" class="input" placeholder="例：正常班、早班、晚班" required />
              </div>

              <div class="input-group">
                <label class="input-label">所屬分店</label>
                <select v-model="form.branch_id" class="input" required>
                  <option v-for="branch in branches" :key="branch.id" :value="branch.id">
                    {{ branch.name }}
                  </option>
                </select>
              </div>

              <div class="input-group">
                <label class="input-label">
                  <input v-model="form.is_default" type="checkbox" class="checkbox" />
                  設為預設班表
                </label>
              </div>

              <div class="input-group">
                <label class="input-label">上班時間</label>
                <input v-model="form.start_time" type="time" class="input" required />
              </div>

              <div class="input-group">
                <label class="input-label">下班時間</label>
                <input v-model="form.end_time" type="time" class="input" required />
              </div>

              <div class="input-group">
                <label class="input-label">休息開始</label>
                <input v-model="form.break_start" type="time" class="input" />
              </div>

              <div class="input-group">
                <label class="input-label">休息結束</label>
                <input v-model="form.break_end" type="time" class="input" />
              </div>

              <div class="input-group">
                <label class="input-label">遲到寬限（分鐘）</label>
                <input v-model.number="form.grace_period_minutes" type="number" class="input" min="0" max="60" />
              </div>

              <div class="input-group">
                <label class="input-label">早退寬限（分鐘）</label>
                <input v-model.number="form.early_leave_minutes" type="number" class="input" min="0" max="60" />
              </div>

              <div class="input-group">
                <label class="input-label">加班起算時間</label>
                <input v-model="form.overtime_start_after" type="time" class="input" placeholder="留空表示不計加班" />
              </div>

              <div class="input-group full-width">
                <label class="input-label">適用日</label>
                <div class="weekday-selector">
                  <button
                    v-for="day in weekdays"
                    :key="day.value"
                    type="button"
                    class="weekday-btn"
                    :class="{ active: form.applicable_days.includes(day.value) }"
                    @click="toggleDay(day.value)"
                  >
                    {{ day.label }}
                  </button>
                </div>
              </div>
            </div>

            <div class="modal-actions">
              <button type="button" class="btn btn-secondary" @click="showModal = false">取消</button>
              <button type="submit" class="btn btn-primary" :disabled="isSubmitting">
                {{ isSubmitting ? '儲存中...' : '儲存' }}
              </button>
            </div>
          </form>
        </div>
      </div>
    </Teleport>

    <!-- Delete Confirmation Modal -->
    <Teleport to="body">
      <div v-if="showDeleteModal" class="modal-overlay" @click.self="showDeleteModal = false">
        <div class="modal-content modal modal-small">
          <div class="modal-icon modal-icon-danger">
            <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
            </svg>
          </div>
          <h3 class="modal-title">確定刪除？</h3>
          <p class="modal-desc text-secondary">
            即將刪除班表「{{ scheduleToDelete?.name }}」，此操作無法復原。
          </p>
          <div class="modal-actions">
            <button class="btn btn-secondary" @click="showDeleteModal = false">取消</button>
            <button class="btn btn-danger" :disabled="!!scheduleToDelete && deletingIds.has(scheduleToDelete.id)" @click="handleDelete">
              {{ scheduleToDelete && deletingIds.has(scheduleToDelete.id) ? '刪除中…' : '確定刪除' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Employee Assignment Modal -->
    <Teleport to="body">
      <div v-if="showAssignModal" class="modal-overlay" @click.self="showAssignModal = false">
        <div class="modal-content modal modal-wide">
          <div class="modal-header-assign">
            <div>
              <h3 class="modal-title">指派員工至班表</h3>
              <p v-if="assigningSchedule" class="modal-subtitle">
                {{ assigningSchedule.name }} ({{ formatTime(assigningSchedule.start_time) }} - {{ formatTime(assigningSchedule.end_time) }})
              </p>
            </div>
            <button class="modal-close-btn" @click="showAssignModal = false">
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" x2="6" y1="6" y2="18" />
                <line x1="6" x2="18" y1="6" y2="18" />
              </svg>
            </button>
          </div>

          <div class="assign-modal-body">
            <!-- Currently Assigned -->
            <div class="assign-section">
              <h4 class="assign-section-title">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <polyline points="16 11 18 13 22 9" />
                </svg>
                目前已指派 ({{ assignedEmployees.length }})
              </h4>

              <div v-if="isLoadingEmployees" class="assign-loading">
                <div class="loading-spinner"></div>
              </div>

              <div v-else-if="assignedEmployees.length === 0" class="assign-empty">
                尚未指派任何員工
              </div>

              <div v-else class="assigned-list">
                <div
                  v-for="es in assignedEmployees"
                  :key="es.id"
                  class="assigned-employee"
                >
                  <div class="employee-avatar">
                    {{ ((es.employee as Employee)?.full_name || '?')[0] }}
                  </div>
                  <div class="employee-info">
                    <span class="employee-name">{{ (es.employee as Employee)?.full_name }}</span>
                    <span class="employee-code">{{ (es.employee as Employee)?.employee_code }}</span>
                  </div>
                  <span class="effective-date">自 {{ es.effective_date }}</span>
                  <button class="remove-btn" title="移除" :disabled="es.id.startsWith('temp-')" @click="handleRemoveAssignment(es)">
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <line x1="18" x2="6" y1="6" y2="18" />
                      <line x1="6" x2="18" y1="6" y2="18" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>

            <!-- Available Employees to Assign -->
            <div class="assign-section">
              <h4 class="assign-section-title">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <line x1="19" x2="19" y1="8" y2="14" />
                  <line x1="22" x2="16" y1="11" y2="11" />
                </svg>
                指派新員工
              </h4>

              <div class="assign-form">
                <div class="input-group">
                  <label class="input-label">生效日期</label>
                  <input
                    v-model="assignEffectiveDate"
                    type="date"
                    class="input"
                  />
                </div>

                <div class="employee-select-list">
                  <div
                    v-for="emp in availableEmployees"
                    :key="emp.id"
                    :class="['employee-select-item', { selected: selectedEmployees.includes(emp.id), assigned: isEmployeeAssigned(emp.id) }]"
                    @click="!isEmployeeAssigned(emp.id) && toggleEmployeeSelection(emp.id)"
                  >
                    <div class="employee-checkbox">
                      <svg v-if="selectedEmployees.includes(emp.id)" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      <svg v-else-if="isEmployeeAssigned(emp.id)" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <polyline points="12 6 12 12 16 14" />
                      </svg>
                    </div>
                    <div class="employee-avatar small">
                      {{ (emp.full_name || '?')[0] }}
                    </div>
                    <div class="employee-info">
                      <span class="employee-name">{{ emp.full_name }}</span>
                      <span class="employee-code">{{ emp.employee_code }}</span>
                    </div>
                    <span v-if="isEmployeeAssigned(emp.id)" class="already-assigned-badge">已指派</span>
                  </div>
                </div>

                <div v-if="selectedEmployees.length > 0" class="assign-footer">
                  <span class="selected-count">已選擇 {{ selectedEmployees.length }} 位員工</span>
                  <button class="btn btn-primary" @click="handleAssign">
                    確認指派
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </main>
</template>

<style scoped>
.schedules-page .back-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  text-decoration: none;
  color: var(--color-accent);
}

.back-link:hover {
  text-decoration: underline;
}

.field-inline {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-secondary);
}

.field-inline .select {
  width: 160px;
}

/* Loading */
.loading-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: var(--space-3xl);
  text-align: center;
}

.loading-spinner-large {
  width: 40px;
  height: 40px;
  border: 3px solid var(--color-border);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* Timetable */
.tt {
  padding: 0;
  overflow: hidden;
  margin-bottom: var(--space-lg);
}

.tt__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding: 20px 24px 12px;
}

.tt__scroll {
  overflow-x: auto;
  padding: 0 24px;
}

.tt__grid {
  display: grid;
  grid-template-columns: 132px minmax(360px, 1fr) 176px;
  column-gap: 20px;
}

.axis {
  position: relative;
  height: 22px;
}

.axis span {
  position: absolute;
  transform: translateX(-50%);
  font-size: 11px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.axis span:first-child { transform: none; }
.axis span:last-child { transform: translateX(-100%); }

.tt__days-head {
  align-self: end;
  padding-bottom: 4px;
}

.tt__row { display: contents; }

.tt__name {
  display: flex;
  flex-direction: column;
  justify-content: center;
  height: 72px;
  border-top: 1px solid var(--color-divider);
}

.tt__name b {
  font-size: 15px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}

.tt__name small {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.track {
  position: relative;
  height: 72px;
  border-top: 1px solid var(--color-divider);
  background-image: repeating-linear-gradient(90deg, var(--color-divider) 0 1px, transparent 1px calc(100% / 9));
}

.block {
  position: absolute;
  top: 12px;
  height: 48px;
  border-radius: 14px;
  padding: 0 14px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  overflow: hidden;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
  transform-origin: left;
  animation: grow 700ms var(--ease-out) both 150ms;
}

.block b {
  font: 700 14px/1.2 var(--font-display);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.block span {
  font-size: 11px;
  opacity: 0.8;
  white-space: nowrap;
}

.brk {
  position: absolute;
  top: 0;
  bottom: 0;
  background: repeating-linear-gradient(135deg, rgba(255, 255, 255, 0.7) 0 4px, rgba(255, 255, 255, 0.25) 4px 8px);
}

:global(.dark) .brk,
:global([data-theme='dark']) .brk {
  background: repeating-linear-gradient(135deg, rgba(255, 255, 255, 0.22) 0 4px, rgba(255, 255, 255, 0.08) 4px 8px);
}

.now {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--color-error-fill);
  z-index: 2;
  border-radius: 2px;
}

.now::before {
  content: '';
  position: absolute;
  top: -4px;
  left: -3px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--color-error-fill);
}

.tt__days {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 72px;
  border-top: 1px solid var(--color-divider);
}

.dd {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 11px;
  font-weight: 600;
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
}

.dd.on {
  background: var(--color-accent-light);
  color: var(--color-accent-ink);
}

.tt__foot {
  display: flex;
  gap: 18px;
  align-items: center;
  padding: 14px 24px;
  font-size: 12px;
  color: var(--color-text-secondary);
  border-top: 1px solid var(--color-divider);
}

@keyframes grow {
  from { transform: scaleX(0); opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .block { animation: none; }
}

/* Schedule cards */
.sc {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.sc__top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
}

.sc__title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sc__title h3 {
  font-size: 17px;
  font-weight: 600;
  margin: 0;
}

.sc__acts {
  display: flex;
  gap: 4px;
}

.sc__acts .icon-btn { background: transparent; }
.sc__acts .icon-btn:hover { background: var(--color-bg-tertiary); }
.sc__acts .icon-btn.primary { color: var(--color-accent); }
.sc__acts .icon-btn.primary:hover { background: var(--color-accent-light); }
.sc__acts .icon-btn.danger:hover {
  background: var(--color-error-light);
  color: var(--color-error-ink);
}

.sc__time {
  border-radius: 18px;
  padding: 18px 22px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.sc__time div span {
  display: block;
  font-size: 12px;
  opacity: 0.8;
  margin-bottom: 2px;
}

.sc__time div b {
  font: 700 32px/1 var(--font-display);
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
}

.sc__time-end { text-align: right; }
.sc__time svg { opacity: 0.5; }

.dl {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px 20px;
  margin: 0;
}

.dl__wide { grid-column: span 2; }

.dl dt {
  font-size: 12px;
  color: var(--color-text-secondary);
  margin-bottom: 2px;
}

.dl dd {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.sc__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 14px;
  border-top: 1px solid var(--color-divider);
  font-size: 13px;
  color: var(--color-text-secondary);
}

.sc__foot span {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* Modal */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: var(--space-lg);
}

.modal-content {
  width: 100%;
  max-width: 560px;
  max-height: 90vh;
  overflow-y: auto;
  padding: var(--space-xl);
  animation: modalIn 0.3s var(--ease-spring);
}

.modal-small {
  max-width: 400px;
  text-align: center;
}

@keyframes modalIn {
  from { opacity: 0; transform: scale(0.95); }
}

.modal-title {
  font-size: 20px;
  font-weight: 600;
  margin-bottom: var(--space-xl);
}

.modal-icon {
  width: 64px;
  height: 64px;
  border-radius: var(--radius-full);
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0 auto var(--space-lg);
}

.modal-icon-danger {
  background: rgba(255, 59, 48, 0.15);
  color: var(--color-error);
}

.modal-desc {
  margin-bottom: var(--space-xl);
}

/* Form */
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--space-lg);
  margin-bottom: var(--space-xl);
}

.input-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.input-group.full-width {
  grid-column: 1 / -1;
}

.checkbox {
  margin-right: var(--space-sm);
}

/* Weekday Selector */
.weekday-selector {
  display: flex;
  gap: var(--space-sm);
}

.weekday-btn {
  width: 40px;
  height: 40px;
  border-radius: var(--radius-full);
  border: 0;
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition: all var(--duration-fast) var(--ease-out);
}

.weekday-btn:hover {
  color: var(--color-accent);
}

.weekday-btn.active {
  background: var(--color-accent-fill);
  border-color: var(--color-accent);
  color: white;
}

.modal-actions {
  display: flex;
  gap: var(--space-md);
  justify-content: flex-end;
}

.btn-danger {
  background: var(--color-error-fill);
  color: white;
}

.btn-danger:hover {
  background: #e6352a;
}

/* Assignment Modal */
.modal-wide {
  max-width: 700px;
}

.modal-header-assign {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: var(--space-xl);
}

.modal-subtitle {
  font-size: 14px;
  color: var(--color-text-secondary);
  margin-top: var(--space-xs);
}

.modal-close-btn {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-full);
  border: none;
  background: var(--color-bg-tertiary);
  color: var(--color-text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--duration-fast);
}

.modal-close-btn:hover {
  background: var(--color-bg-secondary);
  color: var(--color-text-primary);
}

.assign-modal-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-xl);
}

.assign-section {
  background: var(--color-bg-secondary);
  border-radius: var(--radius-lg);
  padding: var(--space-lg);
}

.assign-section-title {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text-primary);
  margin-bottom: var(--space-lg);
}

.assign-section-title svg {
  color: var(--color-accent);
}

.assign-loading {
  display: flex;
  justify-content: center;
  padding: var(--space-xl);
}

.loading-spinner {
  width: 24px;
  height: 24px;
  border: 3px solid var(--color-border);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

.assign-empty {
  text-align: center;
  color: var(--color-text-tertiary);
  padding: var(--space-lg);
}

.assigned-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.assigned-employee {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  padding: var(--space-md);
  background: var(--color-bg-primary);
  border-radius: var(--radius-md);
}

.employee-avatar {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-full);
  background: linear-gradient(135deg, #5856d6, #af52de);
  color: white;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  font-weight: 600;
  flex-shrink: 0;
}

.employee-avatar.small {
  width: 28px;
  height: 28px;
  font-size: 12px;
}

.employee-info {
  flex: 1;
  min-width: 0;
}

.employee-name {
  display: block;
  font-weight: 500;
  color: var(--color-text-primary);
}

.employee-code {
  display: block;
  font-size: 12px;
  color: var(--color-text-tertiary);
}

.effective-date {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.remove-btn {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-full);
  border: none;
  background: transparent;
  color: var(--color-text-tertiary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--duration-fast);
}

.remove-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.remove-btn:hover {
  background: rgba(255, 59, 48, 0.1);
  color: var(--color-error);
}

.assign-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-lg);
}

.employee-select-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  max-height: 240px;
  overflow-y: auto;
}

.employee-select-item {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  padding: var(--space-sm) var(--space-md);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: all var(--duration-fast);
}

.employee-select-item:hover:not(.assigned) {
  background: var(--color-bg-primary);
}

.employee-select-item.selected {
  background: var(--color-accent-light);
}

.employee-select-item.assigned {
  opacity: 0.6;
  cursor: not-allowed;
}

.employee-checkbox {
  width: 20px;
  height: 20px;
  border-radius: var(--radius-sm);
  border: 2px solid var(--color-border-strong);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.employee-select-item.selected .employee-checkbox {
  background: var(--color-accent-fill);
  border-color: var(--color-accent);
  color: white;
}

.employee-select-item.assigned .employee-checkbox {
  background: var(--color-bg-tertiary);
  border-color: var(--color-border);
  color: var(--color-text-tertiary);
}

.already-assigned-badge {
  font-size: 11px;
  background: var(--color-bg-tertiary);
  color: var(--color-text-tertiary);
  padding: 2px 8px;
  border-radius: var(--radius-full);
}

.assign-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-top: var(--space-lg);
  border-top: 1px solid var(--color-divider);
}

.selected-count {
  font-size: 14px;
  color: var(--color-text-secondary);
}

@media (max-width: 768px) {
  .page-header { flex-direction: column; align-items: stretch; }
  .page-header__actions { flex-direction: column; align-items: stretch; }
  .form-grid { grid-template-columns: 1fr; }
}
</style>
