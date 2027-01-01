<script lang="ts">
const LEAD_DATE_FORMATTER = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'long',
  day: 'numeric'
})

const formatDate = (dateStr: string | null | undefined) => {
  if (!dateStr) return '—'
  return LEAD_DATE_FORMATTER.format(new Date(dateStr))
}

const STATUS_OPTIONS = [
  { value: 'NEW', label: '新建' },
  { value: 'CONTACTED', label: '已聯繫' },
  { value: 'QUALIFIED', label: '有意願' },
  { value: 'TRIAL', label: '體驗中' },
  { value: 'NEGOTIATION', label: '洽談中' },
  { value: 'CONVERTED', label: '已轉換' },
  { value: 'LOST', label: '已流失' }
] as const
const STAGES: LeadStatus[] = ['NEW', 'CONTACTED', 'QUALIFIED', 'TRIAL', 'NEGOTIATION', 'CONVERTED']
const STATUS_BADGE: Record<string, string> = {
  NEW: 'badge-teal',
  CONTACTED: 'badge-accent',
  QUALIFIED: 'badge-accent',
  TRIAL: 'badge-purple',
  NEGOTIATION: 'badge-warning',
  CONVERTED: 'badge-success',
  LOST: ''
}
const SOURCE_BADGE: Record<string, string> = {
  SOCIAL_MEDIA: 'src-social',
  WEBSITE: 'badge-accent',
  REFERRAL: 'badge-purple',
  WALK_IN: 'badge-success',
  EVENT: 'badge-warning',
  AD: 'src-ad',
  OTHER: '',
  MEMBER_APP: 'badge-accent'
}

// Single-path icons (lucide outline) for the timeline
const ICONS = {
  flag: 'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z M4 22v-7',
  user: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2 M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
  userPlus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M19 8v6 M22 11h-6',
  userCheck: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M16 11l2 2 4-4',
  note: 'M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z M14 2v6h6',
  phone: 'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z',
  mail: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M22 7l-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7',
  pin: 'M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z M12 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  pulse: 'M22 12h-4l-3 9L9 3l-3 9H2',
  clock: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z M12 6v6l4 2'
} as const

const ACTIVITY_META: Record<LeadActivityType, { title: string; icon: keyof typeof ICONS }> = {
  STATUS_CHANGE: { title: '狀態更新', icon: 'flag' },
  ASSIGNMENT: { title: '指派負責人', icon: 'user' },
  NOTE: { title: '新增備註', icon: 'note' },
  CALL: { title: '電話聯繫', icon: 'phone' },
  EMAIL: { title: '電子郵件', icon: 'mail' },
  VISIT: { title: '到店拜訪', icon: 'pin' },
  TRIAL: { title: '體驗課程', icon: 'pulse' },
  FOLLOW_UP: { title: '跟進紀錄', icon: 'clock' },
  OTHER: { title: '其他紀錄', icon: 'note' }
}

// Types a person can log by hand (STATUS_CHANGE / ASSIGNMENT are written by the backend)
const MANUAL_ACTIVITY_TYPES = ['NOTE', 'CALL', 'EMAIL', 'VISIT', 'TRIAL', 'FOLLOW_UP', 'OTHER'] as const

const DATETIME_FORMATTER = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
})
const formatDateTime = (v: string | null | undefined) => (v ? DATETIME_FORMATTER.format(new Date(v)) : '—')

interface TimelineItem {
  key: string
  tone: 'now' | 'assign' | 'default' | 'future'
  icon: keyof typeof ICONS
  title: string
  time: string
  body?: string | null
}
</script>

<script setup lang="ts">
import { useStoreManager } from '~/composables/useStoreManager'
/**
 * 潛在客戶詳情頁面
 *
 * 顯示詳情、變更階段、指派、轉換為會員
 */
import { MESSAGES } from '~/constants'
import { validateUUIDParam } from '~/utils/validation'
import type { LeadStatus, LeadActivityType } from '~/composables/useLeads'

const { isStoreManager } = useStoreManager()

definePageMeta({
  middleware: 'auth',
  validate: validateUUIDParam('leadId')
})

const route = useRoute()
const router = useRouter()
const toast = useToast()
const { confirm } = useConfirm()

const {
  getLead,
  updateLead,
  assignLead,
  deleteLead,
  convertToMember,
  addActivity,
  getStatusLabel,
  getSourceLabel
} = useLeads()
const { user } = useAuth()
const canSelectAssignee = computed(() => user.value?.role === 'admin' ||
  (user.value?.role !== 'marketing' && user.value?.permissions?.employees?.read === true))
const { fetchAllEmployees } = useEmployees()
const employees = ref<Awaited<ReturnType<typeof fetchAllEmployees>>>([])

const lead = ref<Awaited<ReturnType<typeof getLead>> | null>(null)
const isLoading = ref(true)
const isDeleting = ref(false)

const leadId = computed(() => route.params.leadId as string)
// The backend marks a converted lead with convertedMemberId (and status CONVERTED)
const isConverted = computed(() => lead.value?.status === 'CONVERTED' || !!lead.value?.convertedMemberId)
// CONVERTED is only reachable through the convert action (it creates the member), not by hand
const statusOptions = computed(() =>
  STATUS_OPTIONS.filter(opt => opt.value !== 'CONVERTED' || lead.value?.status === 'CONVERTED')
)

// Convert modal state
const showConvertModal = ref(false)
const isConverting = ref(false)

// Status update modal
const showStatusModal = ref(false)
const newStatus = ref<LeadStatus | ''>('')
const isUpdatingStatus = ref(false)

// Assign modal
const showAssignModal = ref(false)
const newAssigneeId = ref('')
const isAssigning = ref(false)

// A reload that started before a newer change must not write over it
let loadSeq = 0
let pendingWrites = 0

const loadLead = async () => {
  const request = ++loadSeq
  isLoading.value = true
  try {
    // getLead shows the backend's reason itself and resolves null on failure
    const fetched = await getLead(leadId.value, true)
    // A failed reload keeps the lead that is on screen
    if (request === loadSeq && fetched) lead.value = fetched
  } finally {
    if (request === loadSeq) isLoading.value = false
  }
}

onMounted(async () => {
  await Promise.all([loadLead(), canSelectAssignee.value && fetchAllEmployees().then(rows => { employees.value = rows })])
})

// Runs a write whose result is already on screen; the lead is read again when no write is left
const write = async <T>(request: () => Promise<T>) => {
  pendingWrites++
  loadSeq++
  try {
    return await request()
  } finally {
    if (!--pendingWrites) void loadLead()
  }
}

// Update status
const handleUpdateStatus = async () => {
  const row = lead.value
  const next = newStatus.value
  if (!row || !next || isUpdatingStatus.value) return

  const previous = row.status
  row.status = next
  showStatusModal.value = false
  isUpdatingStatus.value = true
  try {
    // updateLead shows the backend's reason itself and resolves null on failure
    if (await write(() => updateLead(leadId.value, { status: next }))) toast.success('狀態已更新')
    else if (row.status === next) row.status = previous
  } finally {
    isUpdatingStatus.value = false
  }
}

// Assign lead
const handleAssign = async () => {
  const row = lead.value
  const next = newAssigneeId.value
  if (!row || !next || isAssigning.value) return

  const previous = { assignedToId: row.assignedToId, assignedTo: row.assignedTo }
  const employee = employees.value.find(e => e.id === next)
  row.assignedToId = next
  if (employee) row.assignedTo = { id: next, fullName: employee.fullName }
  showAssignModal.value = false
  isAssigning.value = true
  try {
    if (await write(() => assignLead(leadId.value, next))) toast.success('已成功指派')
    else if (row.assignedToId === next) Object.assign(row, previous)
  } finally {
    isAssigning.value = false
  }
}

// Convert to member
const handleConvert = async () => {
  if (isConverting.value) return
  isConverting.value = true
  try {
    // convertToMember shows the backend's reason itself and resolves null on failure
    const result = await convertToMember(leadId.value)
    if (!result) return
    toast.success('已成功轉換為會員')
    showConvertModal.value = false
    await router.push(`/members/${result.member.id}`)
  } finally {
    isConverting.value = false
  }
}

// Delete lead
const handleDelete = async () => {
  const confirmed = await confirm({
    title: '刪除潛在客戶',
    message: '確定要刪除此潛在客戶嗎？此操作無法復原。',
    confirmText: '確定刪除',
    confirmVariant: 'danger'
  })

  if (!confirmed || isDeleting.value) return

  isDeleting.value = true
  try {
    // deleteLead shows the backend's reason itself and resolves false on failure
    const deleted = await deleteLead(leadId.value)
    if (!deleted) return
    toast.success('已刪除潛在客戶')
    await router.push('/leads')
  } finally {
    isDeleting.value = false
  }
}

const statusLabelOf = (code: string | null) =>
  code ? STATUS_OPTIONS.find(o => o.value === code)?.label ?? code : ''

const daysSinceCreated = computed(() => {
  if (!lead.value?.createdAt) return 0
  return Math.max(0, Math.floor((Date.now() - new Date(lead.value.createdAt).getTime()) / 86_400_000))
})

// Stage track: LOST is off the funnel, so nothing is marked done or current
const trackSteps = computed(() => {
  const idx = STAGES.indexOf(lead.value?.status as LeadStatus)
  return STAGES.map((value, i) => ({
    value,
    label: statusLabelOf(value),
    state: idx < 0 ? 'todo' : i < idx || (i === idx && value === 'CONVERTED') ? 'done' : i === idx ? 'now' : 'todo'
  }))
})

// Contract §3: activities are newest first; tolerate a backend that does not send them yet
const timeline = computed<TimelineItem[]>(() => {
  const l = lead.value
  if (!l) return []
  const items: TimelineItem[] = []
  const activities = l.activities ?? []
  const hasConvertedLog = activities.some(a => a.type === 'STATUS_CHANGE' && a.newValue === 'CONVERTED')

  if (isConverted.value && l.convertedAt && !hasConvertedLog) {
    items.push({ key: 'converted', tone: 'now', icon: 'userCheck', title: '轉換為會員', time: formatDateTime(l.convertedAt) })
  }

  activities.forEach((a, i) => {
    const meta = ACTIVITY_META[a.type] ?? ACTIVITY_META.OTHER
    let title = meta.title
    let body = a.content
    if (a.type === 'STATUS_CHANGE') {
      title = `狀態更新為「${statusLabelOf(a.newValue)}」`
      if (!body && a.oldValue) body = `由「${statusLabelOf(a.oldValue)}」變更`
    } else if (a.type === 'ASSIGNMENT') {
      title = a.newValue ? `指派給 ${a.newValue}` : '取消指派'
      if (!body && a.oldValue) body = `原負責人：${a.oldValue}`
    }
    items.push({
      key: a.id,
      tone: a.type === 'ASSIGNMENT' ? 'assign' : i === 0 && !items.length ? 'now' : 'default',
      icon: meta.icon,
      title,
      time: [formatDateTime(a.createdAt), a.actor?.fullName].filter(Boolean).join(' · '),
      body
    })
  })

  const origin = [formatDateTime(l.createdAt), l.source ? `來源：${getSourceLabel(l.source)}` : '', l.branch?.name].filter(Boolean)
  items.push({
    key: 'created',
    tone: items.length ? 'default' : 'now',
    icon: 'userPlus',
    title: '建立潛在客戶',
    time: origin.join(' · '),
    body: l.sourceDetail ? `來源說明：${l.sourceDetail}` : null
  })

  if (!isConverted.value && l.status !== 'LOST') {
    items.unshift({ key: 'future', tone: 'future', icon: 'userCheck', title: '轉換為會員', time: '尚未轉換' })
  }
  return items
})

// Manual activity log
const activityType = ref<(typeof MANUAL_ACTIVITY_TYPES)[number]>('NOTE')
const activityContent = ref('')
let tempSeq = 0
const handleAddActivity = async () => {
  const content = activityContent.value.trim()
  const row = lead.value
  if (!content || !row) return

  const type = activityType.value
  const tempId = `temp-${++tempSeq}`
  row.activities = [
    { id: tempId, type, content, oldValue: null, newValue: null, createdAt: new Date().toISOString(), actor: null },
    ...(row.activities ?? [])
  ]
  activityContent.value = ''

  const created = await write(() => addActivity(leadId.value, { type, content }))
  const list = row.activities ?? []
  const index = list.findIndex(item => item.id === tempId)
  if (created) {
    if (index >= 0) list[index] = created
    toast.success('已新增跟進紀錄')
    return
  }
  if (index >= 0) list.splice(index, 1)
  if (activityContent.value.trim()) {
    toast.error(`未能新增的跟進紀錄：${content}`)
  } else {
    activityContent.value = content
    activityType.value = type
  }
}

// Open status modal
const openStatusModal = () => {
  if (lead.value) {
    newStatus.value = lead.value.status
  }
  showStatusModal.value = true
}

// Open assign modal
const openAssignModal = () => {
  newAssigneeId.value = lead.value?.assignedToId ?? ''
  showAssignModal.value = true
}
</script>

<template>
  <div class="page">
    <!-- Loading State -->
    <div v-if="isLoading && !lead" class="loading-container">
      <div class="loading-spinner-large" />
      <p class="text-secondary mt-md">{{ MESSAGES.ACTIONS.LOADING }}</p>
    </div>

    <template v-else-if="lead">
      <!-- Header -->
      <header class="page-header rise">
        <div class="back">
          <button type="button" class="icon-btn" aria-label="返回" @click="router.back()">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
          </button>
          <p class="eyebrow">潛在客戶 · 詳情</p>
        </div>
        <div class="page-header__actions">
          <button
            v-if="!isConverted && lead.status !== 'LOST'"
            type="button"
            class="btn btn-primary"
            :disabled="isConverting || isDeleting"
            @click="showConvertModal = true"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <polyline points="16 11 18 13 22 9" />
            </svg>
            轉換為會員
          </button>
          <button v-if="isStoreManager" type="button" class="btn btn-danger" :disabled="isDeleting" @click="handleDelete">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
            </svg>
            {{ isDeleting ? '刪除中...' : '刪除' }}
          </button>
        </div>
      </header>

      <div class="bento">
        <!-- Hero + stage track -->
        <section class="card hero span-12 rise" style="--i: 1">
          <div class="hero__top">
            <span class="avatar avatar--lg avatar--lavender hero__avatar">{{ lead.fullName[0] }}</span>
            <div>
              <div class="hero__name">
                <h1>{{ lead.fullName }}</h1>
                <button type="button" class="status-btn" aria-label="更新狀態" @click="openStatusModal">
                  <span :class="['badge badge--dot', STATUS_BADGE[lead.status]]">{{ getStatusLabel(lead.status) }}</span>
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                </button>
              </div>
              <div class="hero__meta">
                <span v-if="lead.source" :class="['badge', SOURCE_BADGE[lead.source]]">{{ getSourceLabel(lead.source) }}</span>
                <span v-if="lead.branch">
                  <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" />
                  </svg>
                  {{ lead.branch.name }}
                </span>
                <span>
                  <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M8 2v4" /><path d="M16 2v4" /><rect width="18" height="18" x="3" y="4" rx="2" /><path d="M3 10h18" />
                  </svg>
                  {{ formatDate(lead.createdAt) }} 建立
                </span>
              </div>
            </div>
            <div class="hero__days">
              <span class="display-number">{{ daysSinceCreated }}<small>天</small></span>
              <span class="caption">自建立至今</span>
            </div>
          </div>
          <div class="track" role="list" aria-label="跟進階段">
            <div v-for="(step, i) in trackSteps" :key="step.value" :class="['track__step', step.state]" :style="{ '--i': i }" role="listitem">
              <span class="track__node">
                <svg v-if="step.state === 'done'" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
              </span>
              <span class="track__label">{{ step.label }}</span>
            </div>
          </div>
        </section>

        <!-- Activity timeline -->
        <section class="card card-pad span-7 rise" style="--i: 2">
          <div class="card__header">
            <h2 class="card__title">活動時間軸</h2>
            <span class="caption">由新到舊</span>
          </div>

          <form class="log-form" @submit.prevent="handleAddActivity">
            <select v-model="activityType" class="select log-form__type" aria-label="紀錄類型">
              <option v-for="t in MANUAL_ACTIVITY_TYPES" :key="t" :value="t">{{ ACTIVITY_META[t].title }}</option>
            </select>
            <input v-model="activityContent" class="input log-form__content" maxlength="2000" placeholder="新增跟進紀錄..." aria-label="紀錄內容" />
            <button type="submit" class="btn btn-tinted-gray" :disabled="!activityContent.trim()">新增</button>
          </form>

          <ol class="tl">
            <li v-for="item in timeline" :key="item.key" :class="['tl__item', `tl__item--${item.tone}`]">
              <span class="tl__dot">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="ICONS[item.icon]" /></svg>
              </span>
              <div>
                <div class="tl__title">{{ item.title }}</div>
                <div class="tl__time">{{ item.time }}</div>
                <div v-if="item.body" class="tl__body">{{ item.body }}</div>
                <NuxtLink v-if="item.key === 'converted' && lead.convertedMember" :to="`/members/${lead.convertedMember.id}`" class="tl__link">
                  {{ lead.convertedMember.fullName }}（{{ lead.convertedMember.memberCode }}）
                </NuxtLink>
              </div>
            </li>
          </ol>
        </section>

        <div class="span-5 col">
          <!-- Contact Info -->
          <section class="card card-pad rise" style="--i: 3">
            <div class="card__header"><h2 class="card__title">聯絡資訊</h2></div>
            <div class="kv">
              <div>
                <span class="ico"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="ICONS.phone" /></svg></span>
                <span><small>電話</small><b class="num">{{ lead.phone || '—' }}</b></span>
              </div>
              <div>
                <span class="ico"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="ICONS.mail" /></svg></span>
                <span><small>Email</small><b>{{ lead.email || '—' }}</b></span>
              </div>
              <div v-if="lead.sourceDetail">
                <span class="ico"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18 M19 9l-5 5-4-4-3 3" /></svg></span>
                <span><small>來源說明</small><b>{{ lead.sourceDetail }}</b></span>
              </div>
              <div v-if="lead.existingMember">
                <span class="ico"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="ICONS.userCheck" /></svg></span>
                <span>
                  <small>既有會員</small>
                  <NuxtLink :to="`/members/${lead.existingMember.id}`" class="kv__link">
                    {{ lead.existingMember.fullName }}（{{ lead.existingMember.memberCode }}）
                  </NuxtLink>
                </span>
              </div>
              <div v-if="lead.convertedMember">
                <span class="ico"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="ICONS.userCheck" /></svg></span>
                <span>
                  <small>已轉換會員</small>
                  <NuxtLink :to="`/members/${lead.convertedMember.id}`" class="kv__link">
                    {{ lead.convertedMember.fullName }}（{{ lead.convertedMember.memberCode }}）
                  </NuxtLink>
                </span>
              </div>
            </div>
          </section>

          <!-- Assigned To -->
          <section class="card card-pad rise" style="--i: 4">
            <div class="card__header"><h2 class="card__title">負責人</h2></div>
            <div class="assign">
              <div v-if="lead.assignedTo" class="who">
                <span class="avatar avatar--mint who__avatar">{{ lead.assignedTo.fullName?.charAt(0) }}</span>
                <div class="who__name">{{ lead.assignedTo.fullName }}</div>
              </div>
              <span v-else class="muted">尚未指派</span>
              <button v-if="canSelectAssignee" type="button" class="btn btn-secondary btn-small" @click="openAssignModal">
                {{ lead.assignedTo ? '變更負責人' : '指派負責人' }}
              </button>
            </div>
          </section>

          <!-- Notes -->
          <section class="card card-pad rise" style="--i: 5">
            <div class="card__header"><h2 class="card__title">備註</h2></div>
            <p v-if="lead.notes" class="notes">{{ lead.notes }}</p>
            <p v-else class="muted">尚無備註</p>
          </section>
        </div>
      </div>
    </template>

    <!-- The first load failed or the lead does not exist -->
    <div v-else class="empty-state card card-pad">
      <div class="empty-state__title">找不到潛在客戶</div>
      <div class="empty-state__desc">資料可能已被刪除，或暫時無法載入</div>
      <div class="not-found__actions">
        <button type="button" class="btn btn-secondary" @click="loadLead">重試</button>
        <NuxtLink to="/leads" class="btn btn-primary">返回列表</NuxtLink>
      </div>
    </div>

    <!-- Status Modal -->
    <Teleport to="body">
      <Transition name="modal">
        <div v-if="showStatusModal" class="modal-overlay" @click.self="showStatusModal = false">
          <div class="modal-content modal-sm">
            <div class="modal-header">
              <h3>更新狀態</h3>
              <button class="modal-close" @click="showStatusModal = false">
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" x2="6" y1="6" y2="18" />
                  <line x1="6" x2="18" y1="6" y2="18" />
                </svg>
              </button>
            </div>
            <div class="modal-body">
              <div class="form-group">
                <label class="form-label">選擇狀態</label>
                <select v-model="newStatus" class="input">
                  <option v-for="opt in statusOptions" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </option>
                </select>
              </div>
            </div>
            <div class="modal-footer">
              <button class="btn btn-ghost" @click="showStatusModal = false">取消</button>
              <button
                class="btn btn-primary"
                :disabled="isUpdatingStatus"
                @click="handleUpdateStatus"
              >
                {{ isUpdatingStatus ? '更新中...' : '確定更新' }}
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- Assign Modal -->
    <Teleport to="body">
      <Transition name="modal">
        <div v-if="showAssignModal" class="modal-overlay" @click.self="showAssignModal = false">
          <div class="modal-content modal-sm">
            <div class="modal-header">
              <h3>指派負責人</h3>
              <button class="modal-close" @click="showAssignModal = false">
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" x2="6" y1="6" y2="18" />
                  <line x1="6" x2="18" y1="6" y2="18" />
                </svg>
              </button>
            </div>
            <div class="modal-body">
              <div class="form-group">
                <label class="form-label">選擇負責人</label>
                <select v-model="newAssigneeId" class="input">
                  <option value="">請選擇</option>
                  <option v-for="emp in employees" :key="emp.id" :value="emp.id">
                    {{ emp.fullName }}
                  </option>
                </select>
              </div>
            </div>
            <div class="modal-footer">
              <button class="btn btn-ghost" @click="showAssignModal = false">取消</button>
              <button
                class="btn btn-primary"
                :disabled="isAssigning || !newAssigneeId"
                @click="handleAssign"
              >
                {{ isAssigning ? '指派中...' : '確定指派' }}
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- Convert Modal -->
    <Teleport to="body">
      <Transition name="modal">
        <div v-if="showConvertModal" class="modal-overlay" @click.self="showConvertModal = false">
          <div class="modal-content modal-sm">
            <div class="modal-header">
              <h3>轉換為會員</h3>
              <button class="modal-close" @click="showConvertModal = false">
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" x2="6" y1="6" y2="18" />
                  <line x1="6" x2="18" y1="6" y2="18" />
                </svg>
              </button>
            </div>
            <div class="modal-body">
              <div class="convert-confirmation">
                <div class="convert-icon">
                  <svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                    <polyline points="16 11 18 13 22 9" />
                  </svg>
                </div>
                <p class="convert-message">
                  確定要將 <strong>{{ lead?.fullName }}</strong> 轉換為正式會員嗎？
                </p>
                <p class="convert-hint text-secondary">
                  轉換後將自動建立會員資料，此潛在客戶狀態將更新為「已轉換」。
                </p>
              </div>
            </div>
            <div class="modal-footer">
              <button class="btn btn-ghost" @click="showConvertModal = false">取消</button>
              <button
                class="btn btn-primary"
                :disabled="isConverting"
                @click="handleConvert"
              >
                <span v-if="isConverting" class="btn-spinner"></span>
                {{ isConverting ? '轉換中...' : '確定轉換' }}
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.loading-container { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 400px; }
.card-pad { padding: 20px; }
.not-found__actions { display: flex; gap: 8px; }
.muted { color: var(--color-text-secondary); }
.back { display: flex; align-items: center; gap: 14px; }
.page-header { align-items: center; }

.src-social { background: color-mix(in srgb, var(--color-error-ink) 12%, transparent); color: var(--color-error-ink); }
.src-ad { background: var(--pastel-sky); color: var(--pastel-sky-ink); }

.hero { padding: 28px 32px 30px; border-radius: var(--radius-2xl); box-shadow: var(--shadow-lg); }
.hero__top { display: flex; align-items: center; gap: 20px; }
.hero__avatar { width: 72px; height: 72px; font-size: 28px; }
.hero__name { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
.hero__name h1 { font-size: var(--fs-large-title); font-weight: 700; letter-spacing: -0.01em; line-height: 1.15; }
.status-btn { display: inline-flex; align-items: center; gap: 4px; border: 0; background: var(--color-bg-quaternary); height: 30px; padding: 0 10px 0 4px; border-radius: var(--radius-full); cursor: pointer; color: var(--color-text-secondary); }
.status-btn .badge { height: 24px; font-size: 13px; }
.hero__meta { display: flex; flex-wrap: wrap; gap: 8px 18px; margin-top: 10px; font-size: var(--fs-callout); color: var(--color-text-secondary); align-items: center; }
.hero__meta > span { display: inline-flex; align-items: center; gap: 6px; }
.hero__days { margin-left: auto; text-align: right; }
.hero__days .display-number { font-size: 64px; }
.hero__days .caption { display: block; margin-top: 6px; }

.track { display: grid; grid-template-columns: repeat(6, 1fr); margin-top: 34px; }
.track__step { position: relative; display: flex; flex-direction: column; align-items: center; gap: 10px; text-align: center; }
.track__step::before { content: ''; position: absolute; top: 14px; right: 50%; width: 100%; height: 4px; border-radius: 2px; background: var(--color-bg-tertiary); transform-origin: left; z-index: 0; }
.track__step:first-child::before { display: none; }
.track__step.done::before, .track__step.now::before { background: var(--color-accent-fill); animation: grow 600ms var(--ease-out) both; animation-delay: calc(var(--i) * 90ms + 200ms); }
.track__node { position: relative; z-index: 1; width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; background: var(--color-bg-primary); box-shadow: inset 0 0 0 4px var(--color-bg-tertiary); }
.track__step.done .track__node { background: var(--color-accent-fill); box-shadow: none; color: #fff; }
.track__step.now .track__node { box-shadow: inset 0 0 0 4px var(--color-accent), 0 0 0 7px var(--color-accent-light); }
.track__step.now .track__node::after { content: ''; width: 10px; height: 10px; border-radius: 50%; background: var(--color-accent-fill); }
.track__label { font-size: var(--fs-footnote); color: var(--color-text-secondary); font-weight: 500; }
.track__step.now .track__label { color: var(--color-text-primary); font-weight: 700; }
.track__step.done .track__label { color: var(--color-text-primary); }

.log-form { display: flex; gap: 8px; margin-bottom: 18px; }
.log-form__type { width: 120px; flex-shrink: 0; }
.log-form__content { flex: 1; min-width: 0; }

.tl { display: flex; flex-direction: column; margin: 6px 0 0; padding: 0; list-style: none; }
.tl__item { position: relative; display: grid; grid-template-columns: 40px 1fr; gap: 16px; padding-bottom: 26px; }
.tl__item:last-child { padding-bottom: 0; }
.tl__item::before { content: ''; position: absolute; left: 19px; top: 42px; bottom: 2px; width: 2px; background: var(--color-divider); }
.tl__item:last-child::before { display: none; }
.tl__dot { width: 40px; height: 40px; border-radius: 14px; display: grid; place-items: center; background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.tl__item--now .tl__dot { background: var(--color-accent-fill); color: #fff; box-shadow: 0 0 0 6px var(--color-accent-light); }
.tl__item--assign .tl__dot { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.tl__item--future .tl__dot { background: transparent; color: var(--color-text-secondary); box-shadow: inset 0 0 0 2px var(--color-border-strong); }
.tl__item--future .tl__title { color: var(--color-text-secondary); }
.tl__title { font-weight: 600; line-height: 1.4; }
.tl__time { font-size: var(--fs-caption); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; margin-top: 2px; }
.tl__body { font-size: var(--fs-callout); color: var(--color-text-secondary); margin-top: 6px; white-space: pre-wrap; }
.tl__link, .kv__link { color: var(--color-accent-pressed); font-weight: 500; }

.col { display: flex; flex-direction: column; gap: var(--card-gap); }
.kv { display: grid; gap: 16px; }
.kv > div { display: flex; align-items: flex-start; gap: 12px; }
.kv .ico { width: 32px; height: 32px; border-radius: 10px; display: grid; place-items: center; flex-shrink: 0; background: var(--color-bg-quaternary); color: var(--color-text-secondary); }
.kv small { display: block; font-size: var(--fs-caption); color: var(--color-text-secondary); }
.kv b { font-weight: 500; font-size: var(--fs-body); word-break: break-all; font-variant-numeric: tabular-nums; }
.assign { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.who { display: flex; align-items: center; gap: 12px; }
.who__avatar { width: 44px; height: 44px; }
.who__name { font-weight: 600; }
.notes { font-size: var(--fs-body); line-height: 1.7; white-space: pre-wrap; margin: 0; }

/* Modal */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
  padding: var(--space-lg);
}

.modal-content {
  background: var(--color-bg-primary);
  border-radius: var(--radius-2xl);
  width: 100%;
  max-width: 500px;
  max-height: 90vh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.modal-sm {
  max-width: 400px;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-lg) var(--space-xl);
  border-bottom: 1px solid var(--color-divider);
}

.modal-header h3 {
  font-size: 18px;
  font-weight: 600;
}

.modal-close {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-full);
  border: none;
  background: var(--color-bg-secondary);
  color: var(--color-text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--duration-fast);
}

.modal-close:hover {
  background: var(--color-bg-tertiary);
}

.modal-body {
  padding: var(--space-xl);
  overflow-y: auto;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-md);
  padding: var(--space-lg) var(--space-xl);
  border-top: 1px solid var(--color-divider);
}

/* Form */
.form-group {
  margin-bottom: var(--space-xl);
}

.form-group:last-child {
  margin-bottom: 0;
}

.form-label {
  display: block;
  font-size: 14px;
  font-weight: 500;
  color: var(--color-text-secondary);
  margin-bottom: var(--space-sm);
}

.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-lg);
}

.textarea {
  resize: vertical;
  min-height: 80px;
}

/* Convert Confirmation */
.convert-confirmation {
  text-align: center;
  padding: var(--space-lg) 0;
}

.convert-icon {
  width: 80px;
  height: 80px;
  border-radius: var(--radius-full);
  background: rgba(52, 199, 89, 0.15);
  color: #34c759;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0 auto var(--space-lg);
}

.convert-message {
  font-size: 16px;
  margin-bottom: var(--space-md);
}

.convert-hint {
  font-size: 13px;
}

/* Button Spinner */
.btn-spinner {
  width: 18px;
  height: 18px;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-top-color: white;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
  margin-right: var(--space-sm);
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* Modal Transitions */
.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.3s var(--ease-out);
}

.modal-enter-active .modal-content,
.modal-leave-active .modal-content {
  transition: transform 0.3s var(--ease-out);
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-from .modal-content,
.modal-leave-to .modal-content {
  transform: scale(0.95) translateY(20px);
}

@media (max-width: 768px) {
  .hero__top { flex-wrap: wrap; }
  .hero__days { margin-left: 0; text-align: left; }
  .hero__name h1 { font-size: var(--fs-title-1, 28px); }
  .track__label { font-size: var(--fs-caption); }
  .log-form { flex-wrap: wrap; }
  .form-row { grid-template-columns: 1fr; }
}
</style>
