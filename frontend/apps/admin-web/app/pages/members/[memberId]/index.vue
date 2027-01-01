<script lang="ts">
import { STATUS, LABELS } from '~/constants'

const MEMBER_STATUS_BADGE_MAP: Record<string, { label: string; class: string }> = {
  ACTIVE: { label: STATUS.MEMBER.ACTIVE, class: 'badge-success' },
  EXPIRED: { label: STATUS.MEMBER.EXPIRED, class: 'badge-error' },
  INACTIVE: { label: STATUS.MEMBER.INACTIVE, class: '' },
  SUSPENDED: { label: STATUS.MEMBER.SUSPENDED, class: 'badge-warning' },
  BANNED: { label: STATUS.MEMBER.BANNED, class: 'badge-error' }
}

const CONTRACT_STATUS_BADGE_MAP: Record<string, { label: string; class: string }> = {
  DRAFT: { label: STATUS.CONTRACT.DRAFT, class: '' },
  ACTIVE: { label: STATUS.CONTRACT.ACTIVE, class: 'badge-success' },
  PAUSED: { label: STATUS.CONTRACT.PAUSED, class: 'badge-warning' },
  EXPIRED: { label: STATUS.CONTRACT.EXPIRED, class: 'badge-error' },
  TERMINATED: { label: STATUS.CONTRACT.TERMINATED, class: 'badge-error' },
  CANCELLED: { label: STATUS.CONTRACT.CANCELLED, class: 'badge-error' },
  TRANSFERRED: { label: STATUS.CONTRACT.TRANSFERRED, class: '' }
}

const GENDER_LABEL_MAP: Record<string, string> = {
  M: LABELS.GENDER.MALE,
  F: LABELS.GENDER.FEMALE,
  O: LABELS.GENDER.OTHER,
  MALE: LABELS.GENDER.MALE,
  FEMALE: LABELS.GENDER.FEMALE,
  OTHER: LABELS.GENDER.OTHER
}

const COACH_ROLE_LABEL: Record<string, string> = {
  PRIMARY: '主要教練',
  SECONDARY: '協同教練'
}

const memberDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: 'long',
  day: 'numeric'
})

</script>

<script setup lang="ts">
import { useStoreManager } from '~/composables/useStoreManager'
import { formatNumber } from '@gym-nexus/shared/utils'
import { MESSAGES, PAGES } from '~/constants'
import { validateUUIDParam } from '~/utils/validation'

const { isStoreManager } = useStoreManager()

definePageMeta({
  middleware: 'auth',
  validate: validateUUIDParam('memberId')
})

const route = useRoute()
const router = useRouter()
const { getMember, getMemberBranches, deleteMember, fetchMemberInstructors, fetchMemberCoaches, assignCoach, unassignCoach } = useMembers()
const { fetchContracts, contracts: memberContracts } = useContracts()
const { branches, fetchBranches } = useBranches()

const member = ref<Awaited<ReturnType<typeof getMember>> | null>(null)
const isLoading = ref(true)
const isDeleting = ref(false)
const showDeleteModal = ref(false)
const loadError = ref(false)

const memberId = computed(() => route.params.memberId as string)

const coachAssignments = ref<NonNullable<Awaited<ReturnType<typeof fetchMemberCoaches>>>>([])
const coaches = ref<Array<{ id: string; fullName: string }>>([])
const coachForm = ref<{ coachId: string; role: 'PRIMARY' | 'SECONDARY' }>({ coachId: '', role: 'PRIMARY' })
const isAssigning = ref(false)
const coachOptions = computed(() => coaches.value
  .filter(coach => !coachAssignments.value.some(a => a.coachId === coach.id))
  .map(coach => ({ value: coach.id, label: coach.fullName })))
const coachRoleOptions = Object.entries(COACH_ROLE_LABEL).map(([value, label]) => ({ value, label }))

// Assignments being removed, so a reload that started earlier cannot bring them back
const unassigning = new Set<string>()
let coachRequest = 0
const loadCoaches = async () => {
  const request = ++coachRequest
  const rows = await fetchMemberCoaches(memberId.value)
  // a failed reload keeps the list; "no coach" would be a lie
  if (rows && request === coachRequest) coachAssignments.value = rows.filter(row => !unassigning.has(row.id))
}

const loadCoachOptions = async () => {
  coaches.value = await fetchMemberInstructors(memberId.value)
}

const handleAssignCoach = async () => {
  if (!coachForm.value.coachId || isAssigning.value) return
  isAssigning.value = true
  try {
    if (await assignCoach(memberId.value, { ...coachForm.value })) {
      coachForm.value.coachId = ''
      void loadCoaches()
    }
  } finally {
    isAssigning.value = false
  }
}

const handleUnassignCoach = async (assignmentId: string) => {
  const index = coachAssignments.value.findIndex(row => row.id === assignmentId)
  if (index < 0) return
  const [removed] = coachAssignments.value.splice(index, 1)
  unassigning.add(assignmentId)
  const done = await unassignCoach(memberId.value, assignmentId)
  unassigning.delete(assignmentId)
  if (done) void loadCoaches()
  else if (!coachAssignments.value.some(row => row.id === assignmentId)) coachAssignments.value.splice(index, 0, removed!)
}

const memberships = ref<Awaited<ReturnType<typeof getMemberBranches>>>(null)
const loadMember = async () => {
  isLoading.value = true
  loadError.value = false
  try {
    // getMember / fetchContracts show the backend's reason themselves
    member.value = await getMember(memberId.value)
    if (!member.value) {
      loadError.value = true
      return
    }
    const [result] = await Promise.all([
      getMemberBranches(memberId.value),
      fetchContracts({ memberId: memberId.value, limit: 100 }, true),
      fetchBranches(), loadCoaches(), loadCoachOptions()
    ])
    memberships.value = result
  } finally {
    isLoading.value = false
  }
}

onMounted(loadMember)

const formatDate = (dateStr?: string | null) => {
  if (!dateStr) return '—'
  return memberDateFormatter.format(new Date(dateStr))
}


const getStatusBadge = (status: string) => {
  const normalizedStatus = status?.toUpperCase()
  return MEMBER_STATUS_BADGE_MAP[normalizedStatus] || { label: status, class: '' }
}

const getContractStatusBadge = (status: string) => {
  return CONTRACT_STATUS_BADGE_MAP[status] || { label: status, class: '' }
}

const getGenderLabel = (gender: string | null) => {
  return gender ? GENDER_LABEL_MAP[gender] || gender : '—'
}

const branchName = computed(() =>
  memberships.value?.mainBranch?.name ?? branches.value.find(b => b.id === member.value?.branchId)?.name ?? '—'
)
const activeContractCount = computed(() => memberContracts.value.filter(c => c.status === 'ACTIVE').length)
const totalContractAmount = computed(() => memberContracts.value.reduce((sum, c) => sum + (c.totalAmount ?? 0), 0))

const handleDelete = async () => {
  if (!member.value) return
  isDeleting.value = true
  try {
    // deleteMember shows the backend's reason itself when it fails
    if (await deleteMember(member.value.id)) {
      useToast().success(MESSAGES.SUCCESS.MEMBER_DELETED)
      router.push('/members')
    }
  } finally {
    isDeleting.value = false
    showDeleteModal.value = false
  }
}
</script>

<template>
  <main class="page">
    <!-- Loading State -->
    <div v-if="isLoading" class="loading-container">
      <div class="loading-spinner-large" />
      <p class="text-secondary mt-md">{{ MESSAGES.ACTIONS.LOADING }}</p>
    </div>

    <!-- Error State -->
    <div v-else-if="loadError" class="error-container">
      <div class="error-icon">
        <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" x2="12" y1="8" y2="12" />
          <line x1="12" x2="12.01" y1="16" y2="16" />
        </svg>
      </div>
      <h2 class="error-title">無法載入會員資料</h2>
      <p class="error-desc text-secondary">會員可能不存在或您沒有權限查看此會員</p>
      <div class="error-actions">
        <button class="btn btn-secondary" @click="router.back()">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m15 18-6-6 6-6" />
          </svg>
          返回
        </button>
        <button class="btn btn-primary" @click="loadMember">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
            <path d="M21 3v5h-5" />
          </svg>
          重試
        </button>
      </div>
    </div>

    <template v-else-if="member">
      <button type="button" class="back" @click="router.back()">
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        返回
      </button>
      <header class="page-header rise">
        <div><p class="eyebrow">會員檔案</p></div>
        <div class="page-header__actions">
          <NuxtLink :to="`/members/${member.id}/edit`" class="btn btn-secondary">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /><path d="m15 5 4 4" /></svg>
            編輯
          </NuxtLink>
          <button v-if="isStoreManager" type="button" class="btn btn-danger" @click="showDeleteModal = true">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></svg>
            刪除
          </button>
        </div>
      </header>

      <div class="bento">
        <section class="card--ink card-pad span-12 rise" style="--i: 1">
          <div class="hero-m">
            <div class="hero-m__av">{{ member.fullName?.[0] || '?' }}</div>
            <div>
              <div class="hero-m__row">
                <h1>{{ member.fullName }}</h1>
                <span :class="['badge badge--dot', getStatusBadge(member.status).class]">{{ getStatusBadge(member.status).label }}</span>
              </div>
              <div class="hero-m__meta">
                <span><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="20" height="14" x="2" y="5" rx="2" /><line x1="2" x2="22" y1="10" y2="10" /></svg><span class="mono">{{ member.memberCode }}</span></span>
                <span v-if="member.branchId"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></svg>{{ branchName }}</span>
                <span v-if="member.joinDate"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2v4" /><path d="M16 2v4" /><rect width="18" height="18" x="3" y="4" rx="2" /><path d="M3 10h18" /></svg>{{ formatDate(member.joinDate) }} 加入</span>
              </div>
            </div>
            <div class="hero-m__nums">
              <div><span class="eyebrow">合約</span><span class="n">{{ memberContracts.length }}</span></div>
              <div><span class="eyebrow">有效中</span><span class="n">{{ activeContractCount }}</span></div>
              <div><span class="eyebrow">累計金額</span><span class="n"><small>NT$</small>{{ formatNumber(totalContractAmount) }}</span></div>
            </div>
          </div>
        </section>

        <section class="card card-pad span-6 rise" style="--i: 2">
          <div class="card-title-row">
            <span class="ic-tile ic-tile--sky"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" /></svg></span>
            <h2>{{ MESSAGES.COMMON.CONTACT_INFO }}</h2>
          </div>
          <dl class="kv">
            <div><dt>電話</dt><dd class="mono">{{ member.phone || '—' }}</dd></div>
            <div><dt>Email</dt><dd>{{ member.email || '—' }}</dd></div>
            <div class="member-address"><dt>{{ MESSAGES.FORM.ADDRESS }}</dt><dd>{{ member.address || '—' }}</dd></div>
            <div><dt>緊急聯絡人</dt><dd>{{ member.emergencyContact || '—' }}</dd></div>
            <div><dt>緊急聯絡電話</dt><dd class="mono">{{ member.emergencyPhone || '—' }}</dd></div>
          </dl>
        </section>

        <section class="card card-pad span-6 rise" style="--i: 3">
          <div class="card-title-row">
            <span class="ic-tile ic-tile--lavender"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg></span>
            <h2>{{ MESSAGES.COMMON.PERSONAL_INFO }}</h2>
          </div>
          <dl class="kv">
            <div><dt>主店</dt><dd>{{ branchName }}</dd></div>
            <div v-if="memberships?.branches.length"><dt>其他分店</dt><dd>{{ memberships.branches.map(b => b.name).join('、') }}</dd></div>
            <div><dt>{{ MESSAGES.FORM.ID_NUMBER }}</dt><dd class="mono">{{ member.idNumber || '—' }}</dd></div>
            <div><dt>性別</dt><dd>{{ getGenderLabel(member.gender) }}</dd></div>
            <div><dt>生日</dt><dd class="mono">{{ formatDate(member.birthday) }}</dd></div>
            <div><dt>身高</dt><dd class="mono">{{ member.height ? `${member.height} cm` : '—' }}</dd></div>
            <div><dt>業務</dt><dd>{{ member.salesPersonId ? '已指派' : '—' }}</dd></div>
          </dl>
          <div v-if="member.tags && member.tags.length > 0" class="tags-block">
            <p class="field__label">{{ MESSAGES.FORM.TAGS }}</p>
            <div class="tags-list">
              <span v-for="tag in member.tags" :key="tag" class="badge badge-accent tag">{{ tag }}</span>
            </div>
          </div>
        </section>

        <section v-if="member.notes" class="card card-pad span-12 rise member-notes">
          <div class="card-title-row"><h2>{{ MESSAGES.FORM.NOTES }}</h2></div>
          <p>{{ member.notes }}</p>
        </section>

        <section class="card card-pad span-12 rise" style="--i: 4" data-test="member-coaches">
          <div class="card-title-row">
            <span class="ic-tile ic-tile--mint"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg></span>
            <h2>教練</h2>
          </div>
          <p v-if="coachAssignments.length === 0" class="coach-empty">尚未指派教練</p>
          <ul v-else class="coach-list">
            <li v-for="assignment in coachAssignments" :key="assignment.id" class="list-row">
              <span class="avatar avatar--mint">{{ assignment.coachName?.[0] || '?' }}</span>
              <div class="coach-list__main">
                <span class="coach-list__name">{{ assignment.coachName }}</span>
                <span class="coach-list__meta mono">{{ formatDate(assignment.assignedAt) }} 指派</span>
              </div>
              <span :class="['badge', { 'badge-accent': assignment.role === 'PRIMARY' }]">{{ COACH_ROLE_LABEL[assignment.role] }}</span>
              <button
                type="button"
                class="btn btn-ghost btn-small"
                :aria-label="`解除指派 ${assignment.coachName}`"
                @click="handleUnassignCoach(assignment.id)"
              >
                解除
              </button>
            </li>
          </ul>
          <form class="coach-add" @submit.prevent="handleAssignCoach">
            <FormSelect v-model="coachForm.coachId" label="指派教練" placeholder="選擇教練" :options="coachOptions" />
            <FormSelect v-model="coachForm.role" label="角色" :options="coachRoleOptions" />
            <button type="submit" class="btn btn-primary" :disabled="!coachForm.coachId || isAssigning">{{ isAssigning ? '指派中…' : '指派' }}</button>
          </form>
        </section>
      </div>

      <div class="sec-head rise" style="--i: 5">
        <h2>{{ PAGES.MEMBERS.CONTRACT_HISTORY }}</h2>
        <NuxtLink :to="`/contracts/new?member=${member.id}`" class="btn btn-primary btn-small">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="M12 5v14" /></svg>
          {{ PAGES.CONTRACTS.ADD_CONTRACT }}
        </NuxtLink>
      </div>

      <div v-if="memberContracts.length === 0" class="empty-state card rise" style="--i: 6">
        <p class="empty-state__desc">{{ PAGES.MEMBERS.NO_CONTRACTS }}</p>
      </div>

      <div v-else class="cgrid rise" style="--i: 6">
        <NuxtLink
          v-for="contract in memberContracts"
          :key="contract.id"
          :to="`/contracts/${contract.id}`"
          :class="['ccard card card-pad card-interactive', { 'ccard--past': contract.status !== 'ACTIVE' && contract.status !== 'PAUSED' }]"
        >
          <div class="ccard__top">
            <code class="code-tag">{{ contract.contractNo }}</code>
            <span :class="['badge badge--dot', getContractStatusBadge(contract.status).class]">{{ getContractStatusBadge(contract.status).label }}</span>
          </div>
          <h3 class="ccard__plan">{{ contract.plan?.name || '—' }}</h3>
          <div class="ccard__dates mono">
            {{ formatDate(contract.startDate) }}
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></svg>
            {{ formatDate(contract.endDate) }}
          </div>
          <div class="ccard__sale mono">
            <span>簽約日 {{ formatDate(contract.signDate) }}</span>
            <span>銷售人員 {{ contract.salesPerson?.fullName || '—' }}</span>
          </div>
          <div class="ccard__summary mono">
            <span v-if="contract.remainingCounts != null">剩 {{ contract.remainingCounts }}<template v-if="contract.soldCounts != null">／共 {{ contract.soldCounts }}</template> 堂</span>
            <span class="ccard__amt"><small>NT$</small> {{ formatNumber(contract.totalAmount) }}</span>
          </div>
        </NuxtLink>
      </div>
      <LegacyContracts :key="member.id" :member-id="member.id" :contracts="memberContracts" />
    </template>

    <!-- Delete Modal -->
    <Teleport to="body">
      <div v-if="isStoreManager && showDeleteModal" class="modal-overlay" @click.self="showDeleteModal = false">
        <div class="modal-content modal">
          <div class="modal-icon modal-icon-danger">
            <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
            </svg>
          </div>
          <h3 class="modal-title">{{ MESSAGES.CONFIRM.DELETE_TITLE }}</h3>
          <p class="modal-desc text-secondary">
            {{ PAGES.MEMBERS.DELETE_WARNING }}「{{ member?.fullName }}」
          </p>
          <div class="modal-actions">
            <button class="btn btn-secondary" @click="showDeleteModal = false">{{ MESSAGES.FORM.CANCEL }}</button>
            <button class="btn btn-danger" :disabled="isDeleting" @click="handleDelete">
              {{ isDeleting ? MESSAGES.ACTIONS.DELETING : MESSAGES.CONFIRM.CONFIRM_DELETE }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </main>
</template>

<style scoped>
.member-detail-page {
  max-width: 1200px;
  margin: 0 auto;
}

/* Loading */
.loading-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: var(--space-3xl);
}

/* Error State */
.error-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: var(--space-3xl);
  text-align: center;
  min-height: 400px;
}

.error-icon {
  width: 80px;
  height: 80px;
  border-radius: var(--radius-full);
  background: rgba(239, 68, 68, 0.1);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-error);
  margin-bottom: var(--space-lg);
}

.error-title {
  font-size: 20px;
  font-weight: 600;
  color: var(--color-text-primary);
  margin-bottom: var(--space-sm);
}

.error-desc {
  font-size: 15px;
  margin-bottom: var(--space-xl);
  max-width: 400px;
}

.error-actions {
  display: flex;
  gap: var(--space-md);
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

/* Header */
.page-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-xl);
  animation: fadeDown 0.5s var(--ease-out);
}

@keyframes fadeDown {
  from { opacity: 0; transform: translateY(-10px); }
}

.back-btn {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-md);
  border: none;
  background: transparent;
  color: var(--color-accent);
  font-size: 15px;
  font-weight: 500;
  cursor: pointer;
  border-radius: var(--radius-sm);
  transition: background var(--duration-fast) var(--ease-out);
}

.back-btn:hover {
  background: var(--color-accent-light);
}

.header-actions {
  display: flex;
  gap: var(--space-sm);
}

.btn-danger {
  color: var(--color-error);
}

.btn-danger:hover {
  background: rgba(255, 59, 48, 0.1);
}

/* Profile Hero */
.profile-hero {
  display: flex;
  align-items: center;
  gap: var(--space-xl);
  padding: var(--space-2xl);
  margin-bottom: var(--space-xl);
  animation: fadeUp 0.6s var(--ease-out) 0.1s backwards;
}

@keyframes fadeUp {
  from { opacity: 0; transform: translateY(20px); }
}

.profile-avatar-large {
  width: 100px;
  height: 100px;
  border-radius: var(--radius-2xl);
  background: linear-gradient(135deg, #007aff, #5856d6);
  color: white;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 40px;
  font-weight: 600;
  flex-shrink: 0;
}

.profile-info {
  flex: 1;
}

.profile-header-row {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  margin-bottom: var(--space-md);
}

.badge-large {
  font-size: 14px;
  padding: 6px 14px;
}

.profile-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-lg);
}

.meta-item {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  color: var(--color-text-secondary);
  font-size: 15px;
}

/* Content Grid */
.content-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: var(--space-lg);
  margin-bottom: var(--space-2xl);
}

.detail-card {
  padding: var(--space-xl);
  animation: fadeUp 0.6s var(--ease-out) backwards;
}

.detail-card:nth-child(1) { animation-delay: 0.15s; }
.detail-card:nth-child(2) { animation-delay: 0.2s; }
.detail-card:nth-child(3) { animation-delay: 0.25s; }

.card-title {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text-primary);
  margin-bottom: var(--space-lg);
}

.card-title svg {
  color: var(--color-accent);
}

.info-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--space-lg);
}

.info-item {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.info-item label {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-tertiary);
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.info-item span {
  font-size: 15px;
  color: var(--color-text-primary);
}

/* Tags */
.tags-card {
  grid-column: 1 / -1;
}

.tags-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

.tag {
  padding: 6px 14px;
  background: var(--color-accent-light);
  color: var(--color-accent-ink);
  border-radius: var(--radius-full);
  font-size: 13px;
  font-weight: 500;
}

/* Contracts Section */
.contracts-section {
  animation: fadeUp 0.6s var(--ease-out) 0.3s backwards;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-lg);
}

.contracts-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: var(--space-md);
}

.contract-card {
  padding: var(--space-lg);
  text-decoration: none;
  color: inherit;
}

.contract-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-sm);
}

.contract-no {
  font-family: var(--font-mono);
  font-size: 12px;
  padding: 2px 8px;
  background: var(--color-bg-tertiary);
  border-radius: var(--radius-sm);
  color: var(--color-text-secondary);
}

.plan-name {
  font-size: 17px;
  font-weight: 600;
  margin-bottom: var(--space-sm);
}

.contract-dates {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: 13px;
  color: var(--color-text-secondary);
  margin-bottom: var(--space-md);
}

.contract-amount {
  font-size: 20px;
  font-weight: 600;
  color: var(--color-accent);
}

.empty-contracts {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: var(--space-2xl);
  text-align: center;
}

.empty-icon {
  width: 64px;
  height: 64px;
  border-radius: var(--radius-full);
  background: var(--color-bg-tertiary);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-tertiary);
  margin-bottom: var(--space-md);
}

/* Modal */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  animation: fadeIn 0.2s var(--ease-out);
}

@keyframes fadeIn {
  from { opacity: 0; }
}

.modal-content {
  width: 100%;
  max-width: 400px;
  padding: var(--space-xl);
  margin: var(--space-lg);
  text-align: center;
  animation: modalIn 0.3s var(--ease-spring);
}

@keyframes modalIn {
  from { opacity: 0; transform: scale(0.95); }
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

.modal-title {
  font-size: 20px;
  font-weight: 600;
  margin-bottom: var(--space-sm);
}

.modal-desc {
  font-size: 15px;
  margin-bottom: var(--space-xl);
}

.modal-actions {
  display: flex;
  gap: var(--space-md);
  justify-content: center;
}

.btn-danger {
  background: var(--color-error-fill);
  color: white;
}

.btn-danger:hover {
  background: #e6352a;
}

/* Responsive */
@media (max-width: 768px) {
  .profile-hero {
    flex-direction: column;
    text-align: center;
    padding: var(--space-xl);
  }

  .profile-header-row {
    flex-direction: column;
  }

  .profile-meta {
    justify-content: center;
  }

  .info-grid {
    grid-template-columns: 1fr;
  }

  .page-header {
    flex-direction: column;
    gap: var(--space-md);
    align-items: flex-start;
  }

  .header-actions {
    width: 100%;
  }

  .header-actions .btn {
    flex: 1;
  }
}
</style>

<style scoped>
.mono { font-variant-numeric: tabular-nums; }
.loading-container, .error-container { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: var(--space-3xl); text-align: center; }
.error-container { min-height: 400px; }
.error-icon { width: 80px; height: 80px; border-radius: var(--radius-full); background: var(--color-error-light); display: flex; align-items: center; justify-content: center; color: var(--color-error-ink); margin-bottom: var(--space-lg); }
.error-title { font-size: 20px; font-weight: 600; margin-bottom: var(--space-sm); }
.error-desc { font-size: 15px; margin-bottom: var(--space-xl); max-width: 400px; }
.error-actions { display: flex; gap: var(--space-md); }
.loading-spinner-large { width: 40px; height: 40px; border: 3px solid var(--color-border); border-top-color: var(--color-accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.back { display: inline-flex; align-items: center; gap: 2px; margin: 0 0 6px -6px; padding: 4px 10px 4px 4px; border: 0; background: transparent; border-radius: var(--radius-full); color: var(--color-accent); font-size: 14px; font-weight: 500; cursor: pointer; }
.back:hover { background: var(--color-accent-light); }
.code-tag { font: 500 12px/1.4 var(--font-mono); color: var(--color-text-secondary); background: var(--color-bg-tertiary); padding: 2px 8px; border-radius: 8px; white-space: nowrap; }
.hero-m { display: grid; grid-template-columns: auto 1fr auto; gap: 28px; align-items: center; }
.hero-m__av { width: 96px; height: 96px; border-radius: 50%; display: grid; place-items: center; font-size: 40px; font-weight: 600; color: #fff; background: linear-gradient(135deg, #0a84ff, #5e5ce6); box-shadow: 0 0 0 4px rgba(255, 255, 255, 0.12); }
.hero-m h1 { color: #fff; font-size: 34px; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; }
.hero-m__row { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
.hero-m .badge-success { background: rgba(48, 209, 88, 0.18); color: #30d158; }
.hero-m__meta { display: flex; flex-wrap: wrap; gap: 6px 20px; color: rgba(245, 245, 247, 0.72); font-size: 14px; }
.hero-m__meta > span { display: inline-flex; align-items: center; gap: 6px; }
.hero-m__nums { display: flex; gap: 36px; padding-left: 36px; border-left: 1px solid rgba(255, 255, 255, 0.12); }
.hero-m__nums div { display: flex; flex-direction: column; gap: 6px; }
.hero-m__nums .n { font-family: var(--font-display); font-size: 44px; line-height: 1; font-weight: 700; letter-spacing: -0.04em; font-variant-numeric: tabular-nums; }
.hero-m__nums .n small { font-size: 0.42em; letter-spacing: 0; opacity: 0.6; margin-right: 3px; font-weight: 600; }
.card-title-row { display: flex; align-items: center; gap: 10px; margin-bottom: 18px; }
.card-title-row h2 { font-size: 17px; font-weight: 600; }
.ic-tile { width: 36px; height: 36px; border-radius: 11px; display: grid; place-items: center; flex-shrink: 0; }
.ic-tile--sky { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.ic-tile--lavender { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.ic-tile--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.coach-empty { margin: 0 0 16px; font-size: 15px; color: var(--color-text-secondary); }
.coach-list { list-style: none; margin: 0 -16px 16px; padding: 0; }
.coach-list__main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.coach-list__name { font-size: 15px; font-weight: 600; }
.coach-list__meta { font-size: 13px; color: var(--color-text-secondary); }
.coach-add { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) auto; gap: 12px; align-items: end; padding-top: 16px; border-top: 1px solid var(--color-divider); }
.coach-add .btn { min-height: 44px; }
.kv { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px 20px; margin: 0; }
.member-address { grid-column: 1 / -1; }
.member-notes p { white-space: pre-wrap; overflow-wrap: anywhere; }
.kv dt { font-size: 12px; font-weight: 600; color: var(--color-text-secondary); margin-bottom: 3px; }
.kv dd { margin: 0; font-size: 15px; font-weight: 500; overflow-wrap: anywhere; }
.tags-block { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--color-divider); }
.tags-block .field__label { margin-bottom: 8px; color: var(--color-text-secondary); }
.tags-list { display: flex; gap: 8px; flex-wrap: wrap; }
.tag { height: 26px; padding: 0 12px; font-size: 13px; }
.sec-head { display: flex; align-items: baseline; justify-content: space-between; margin: 28px 0 12px; }
.sec-head h2 { font-size: 22px; font-weight: 600; }
.cgrid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.ccard { display: flex; flex-direction: column; gap: 10px; text-decoration: none; color: inherit; }
.ccard__top { display: flex; justify-content: space-between; align-items: center; }
.ccard__plan { font-size: 19px; font-weight: 600; }
.ccard__dates, .ccard__sale { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--color-text-secondary); }
.ccard__sale { flex-wrap: wrap; gap: 4px 16px; overflow-wrap: anywhere; }
.ccard__summary { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 12px; margin-top: auto; padding-top: 6px; font-size: 15px; font-weight: 600; }
.ccard__amt { margin-left: auto; font-size: 26px; font-weight: 700; letter-spacing: -0.02em; }
.ccard__amt small { font-size: 13px; font-weight: 600; color: var(--color-text-secondary); }
.ccard--past { background: var(--color-bg-quaternary); box-shadow: none; }

/* Modal */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  animation: fadeIn 0.2s var(--ease-out);
}

@keyframes fadeIn {
  from { opacity: 0; }
}

.modal-content {
  width: 100%;
  max-width: 400px;
  padding: var(--space-xl);
  margin: var(--space-lg);
  text-align: center;
  animation: modalIn 0.3s var(--ease-spring);
}

@keyframes modalIn {
  from { opacity: 0; transform: scale(0.95); }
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

.modal-title {
  font-size: 20px;
  font-weight: 600;
  margin-bottom: var(--space-sm);
}

.modal-desc {
  font-size: 15px;
  margin-bottom: var(--space-xl);
}

.modal-actions {
  display: flex;
  gap: var(--space-md);
  justify-content: center;
}

@media (max-width: 900px) {
  .hero-m { grid-template-columns: auto minmax(0, 1fr); }
  .hero-m__row { flex-wrap: wrap; overflow-wrap: anywhere; }
  .hero-m__nums { grid-column: 1 / -1; padding: 16px 0 0; border-left: 0; border-top: 1px solid rgba(255, 255, 255, 0.12); }
  .cgrid { grid-template-columns: 1fr; }
  .coach-add { grid-template-columns: 1fr; }
}
@media (max-width: 520px) {
  .hero-m { gap: 16px; }
  .hero-m__av { width: 56px; height: 56px; font-size: 26px; }
  .hero-m h1 { font-size: 24px; }
  .hero-m__nums { gap: 16px; flex-wrap: wrap; }
  .hero-m__nums .n { font-size: 32px; }
}
</style>
