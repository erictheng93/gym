<template>
  <div class="page--mobile stu-page">
    <header class="lt rise">
      <div>
        <h1>學員管理</h1>
        <p v-if="!loading && !listError">共 {{ total }} 位指派學員</p>
      </div>
    </header>

    <div class="tools">
      <div class="search rise" style="--i: 1">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z" /></svg>
        <input
          v-model="searchQuery"
          class="input"
          type="search"
          placeholder="搜尋學員姓名、電話或會員編號"
          aria-label="搜尋學員"
          @input="debouncedSearch"
        >
      </div>

      <div class="chips rise" style="--i: 2">
        <button class="chip" :aria-pressed="roleFilter === ''" @click="setRoleFilter('')">全部</button>
        <button class="chip" :aria-pressed="roleFilter === 'PRIMARY'" @click="setRoleFilter('PRIMARY')">
          <i style="color: var(--color-accent)" />主教練
        </button>
        <button class="chip" :aria-pressed="roleFilter === 'SECONDARY'" @click="setRoleFilter('SECONDARY')">
          <i style="color: var(--color-purple)" />副教練
        </button>
        <span class="sep" />
        <button class="chip" :aria-pressed="statusFilter === 'ACTIVE'" @click="setStatusFilter(statusFilter === 'ACTIVE' ? '' : 'ACTIVE')">
          有效合約
        </button>
      </div>
    </div>

    <div v-if="loading" class="state-box">
      <div class="apple-spinner" />
      <p>載入學員資料中...</p>
    </div>

    <div v-else-if="listError" class="empty-state" role="status">
      <p>{{ listError }}</p>
      <button type="button" class="btn" @click="loadStudents()">重新載入</button>
    </div>
    <div v-else-if="students.length === 0" class="empty-state">
      <div class="empty-state__art">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
        </svg>
      </div>
      <h3 class="empty-state__title">尚未有指派的學員</h3>
      <p class="empty-state__desc">當有學員指派給您時，將會顯示在這裡</p>
    </div>

    <div v-else class="list stu rise" style="--i: 3; margin-top: 8px">
      <div
        v-for="student in students"
        :key="student.id"
        class="list-row list-row--interactive"
        @click="goToStudent(student.id)"
      >
        <span class="avatar" :class="{ 'avatar--lavender': student.role !== 'PRIMARY' }">{{ getInitials(student.full_name) }}</span>
        <span class="list-row__main">
          <span class="nm">
            <b>{{ student.full_name }}</b>
            <span class="badge" :class="student.role === 'PRIMARY' ? 'badge-accent' : 'badge-purple'">
              {{ student.role === 'PRIMARY' ? '主教練' : '副教練' }}
            </span>
          </span>
          <span class="sub">{{ student.member_code }} · {{ formatPhone(student.phone ?? '') }}</span>
          <span class="meta">
            <span v-if="student.completed_classes != null"><b>{{ student.completed_classes }}</b> 堂</span>
            <span v-if="contractLine(student)">{{ contractLine(student) }}</span>
            <span v-if="student.current_goal" class="badge badge-success">{{ getGoalText(student.current_goal) }}</span>
          </span>
        </span>
        <svg class="list-row__chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6" /></svg>
      </div>
    </div>

    <button v-if="students.length > 0 && students.length < total" class="loadmore rise" style="--i: 4" :disabled="loading" @click="loadMore">
      載入更多
      <span>{{ students.length }} / {{ total }}</span>
    </button>
  </div>
</template>

<script lang="ts">
const GOAL_TEXTS: Record<string, string> = {
  WEIGHT_LOSS: '減重',
  MUSCLE_GAIN: '增肌',
  BODY_SHAPE: '體態雕塑',
  HEALTH: '健康維持',
  OTHER: '其他',
}
</script>

<script setup lang="ts">
definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const { students, loading, listError, total, fetchStudents } = useStudents()

const searchQuery = ref('')
const roleFilter = ref('')
const statusFilter = ref('')
const offset = ref(0)
const limit = 20

// Debounced search
let searchTimeout: ReturnType<typeof setTimeout>
const debouncedSearch = () => {
  clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    offset.value = 0
    loadStudents()
  }, 300)
}

const setRoleFilter = (role: string) => {
  roleFilter.value = role
  offset.value = 0
  loadStudents()
}

const setStatusFilter = (status: string) => {
  statusFilter.value = status
  offset.value = 0
  loadStudents()
}

const loadStudents = async () => {
  await fetchStudents({
    search: searchQuery.value || undefined,
    role: roleFilter.value as 'PRIMARY' | 'SECONDARY' || undefined,
    status: statusFilter.value || undefined,
    limit,
    offset: offset.value,
  })
}

const loadMore = async () => {
  if (loading.value) return
  offset.value += limit
  await fetchStudents({
    search: searchQuery.value || undefined,
    role: roleFilter.value as 'PRIMARY' | 'SECONDARY' || undefined,
    status: statusFilter.value || undefined,
    limit,
    offset: offset.value,
  })
}

const goToStudent = (id: string) => {
  router.push(`/students/${id}`)
}

const getInitials = (name: string) => {
  if (!name) return '?'
  return name.charAt(0).toUpperCase()
}

const formatPhone = (phone: string) => {
  if (!phone) return ''
  // Format: 0912-XXX-XXX
  if (phone.length === 10) {
    return `${phone.slice(0, 4)}-XXX-${phone.slice(7)}`
  }
  return phone.replace(/(\d{4})(\d{3})(\d{3})/, '$1-XXX-$3')
}

const contractLine = (student: { active_contracts?: unknown }) => {
  const list = student.active_contracts
  if (!Array.isArray(list) || !list.length) return ''
  const c = list[0] as { plan_name?: string; end_date?: string; remaining_counts?: number | null }
  const tail = c.remaining_counts != null ? `剩 ${c.remaining_counts} 堂` : c.end_date ? `${formatDate(c.end_date)} 到期` : ''
  const extra = list.length > 1 ? `（+${list.length - 1}）` : ''
  return [c.plan_name, tail].filter(Boolean).join(' · ') + extra
}
const getGoalText = (goalType: string) => GOAL_TEXTS[goalType] || goalType

onBeforeUnmount(() => {
  if (searchTimeout) clearTimeout(searchTimeout)
})

onMounted(() => {
  loadStudents()
})
</script>

<style scoped>
.lt { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 12px 0 18px; }
.lt h1 { font-size: var(--fs-large-title); line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; }
.lt p { margin-top: 4px; font-size: var(--fs-body); color: var(--color-text-secondary); }

.search .input { height: 48px; font-size: 16px; padding-left: 44px; }
.search svg { left: 16px; }

.tools .chips { margin-top: 12px; }
.chips { margin: 0 -20px; padding: 2px 20px 6px; gap: 6px; }
.chip { height: 44px; padding: 0 15px; font-size: var(--fs-callout); }
.chip i { width: 8px; height: 8px; border-radius: 50%; background: currentColor; opacity: 0.9; }
.sep { width: 1px; height: 20px; background: var(--color-divider); flex-shrink: 0; align-self: center; margin: 0 2px; }

.state-box { display: flex; flex-direction: column; align-items: center; padding: 80px 20px; color: var(--color-text-secondary); }
.state-box p { margin-top: 16px; }

.stu .list-row { min-height: 92px; padding: 14px 16px; --divider-inset: 78px; gap: 14px; }
.stu .avatar { width: 48px; height: 48px; font-size: 17px; }
.nm { display: flex; align-items: center; gap: 8px; }
.nm b { font-size: 16px; font-weight: 600; white-space: nowrap; }
.sub { display: block; margin-top: 1px; font-size: var(--fs-footnote); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.meta { display: flex; align-items: center; gap: 10px; margin-top: 6px; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.meta b { font-weight: 600; color: var(--color-text-primary); font-variant-numeric: tabular-nums; }
.stu .badge { height: 20px; padding: 0 8px; font-size: 11px; }


@media (min-width: 1024px) {
  .page--mobile.stu-page { max-width: 1040px; }
  .lt { padding: 26px 0 20px; }
  .tools { display: flex; align-items: center; gap: 16px; }
  .tools .search { flex: 0 1 400px; min-width: 0; }
  .tools .chips { margin: 0; padding: 2px 0; flex-wrap: wrap; overflow: visible; }
  .stu { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-top: 16px !important; background: none; box-shadow: none; overflow: visible; }
  .stu .list-row { background: var(--color-bg-primary); border-radius: var(--radius-xl); box-shadow: var(--shadow-sm); }
  .stu .list-row::before { display: none; }
  .stu .list-row--interactive:hover { background: var(--color-bg-quaternary); }
}
</style>
