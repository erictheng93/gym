<script lang="ts">
const numberFormatter = new Intl.NumberFormat('zh-TW')

const CATEGORY_LABELS: Record<string, string> = {
  YOGA: '瑜珈',
  CARDIO: '有氧',
  STRENGTH: '重訓',
  DANCE: '舞蹈',
  SPINNING: '飛輪',
  PILATES: '皮拉提斯',
  BOXING: '拳擊',
  SWIMMING: '游泳',
  OTHER: '其他',
}
</script>

<script setup lang="ts">
import { MESSAGES } from '~/constants'
import { useReports } from '~/composables/useReports'
import type { CoachPerformanceReport, CoachPerformanceData } from '~/composables/useReports'

definePageMeta({
  middleware: 'auth'
})

const { branches, fetchBranches } = useBranches()
const { getCoachPerformanceReport } = useReports()

const selectedBranch = ref('')
const selectedPeriod = ref<'month' | 'quarter' | 'year'>('month')
const loading = ref(true)
const report = ref<CoachPerformanceReport | null>(null)
const selectedCoach = ref<CoachPerformanceData | null>(null)
const showDetail = ref(false)

let reportSeq = 0
const loadReport = async () => {
  const seq = ++reportSeq
  try {
    loading.value = true
    const branchId = selectedBranch.value || undefined
    const result = await getCoachPerformanceReport(selectedPeriod.value, undefined, branchId)
    if (seq !== reportSeq) return
    report.value = result
  } catch (error) {
    if (seq !== reportSeq) return
    console.error('Failed to load coach performance report:', error)
  } finally {
    if (seq === reportSeq) loading.value = false
  }
}

const formatNumber = (value: number) => {
  return numberFormatter.format(value)
}

const formatPercent = (value: number | null) => {
  if (value === null) return '-'
  return `${value.toFixed(1)}%`
}

const formatRating = (value: number | null) => {
  if (value === null) return '-'
  return value.toFixed(1)
}

const getCategoryLabel = (category: string | null) => {
  return CATEGORY_LABELS[category || ''] || category || '其他'
}

const openDetail = (coach: CoachPerformanceData) => {
  selectedCoach.value = coach
  showDetail.value = true
}

const closeDetail = () => {
  showDetail.value = false
  selectedCoach.value = null
}

const exportReport = async (format: 'csv' | 'excel') => {
  const config = useRuntimeConfig()
  const baseURL = config.public.apiBaseUrl || 'http://localhost:8056'
  const params = new URLSearchParams()
  params.append('period', selectedPeriod.value)
  params.append('format', format)
  if (selectedBranch.value) params.append('branch_id', selectedBranch.value)

  window.open(`${baseURL}/api/reports/coach-performance/export?${params}`, '_blank')
}

// Sort coaches by classes taught and pre-slice top categories for template rendering
const sortedCoaches = computed(() => {
  if (!report.value) return []
  return [...report.value.data]
    .sort((a, b) => b.metrics.classes_taught - a.metrics.classes_taught)
    .map(coach => ({
      ...coach,
      topCategories: coach.details.classes_by_category.slice(0, 3)
    }))
})

const avatarTones = ['', 'avatar--lavender', 'avatar--mint', 'avatar--peach', 'avatar--rose', 'avatar--gray']
const badgeTones = ['badge-accent', 'badge-purple', 'badge-teal']
const ratingColor = (r: number | null) => {
  if (r === null) return 'var(--color-text-secondary)'
  if (r >= 4.5) return 'var(--color-success-ink)'
  if (r >= 3.5) return 'var(--color-accent-pressed)'
  return 'var(--color-warning-ink)'
}
const attendanceColor = (v: number | null) => {
  if (v === null) return 'var(--color-text-secondary)'
  if (v >= 92) return 'var(--color-success-ink)'
  if (v >= 85) return 'var(--color-accent-pressed)'
  return 'var(--color-warning-ink)'
}
const starFill = (i: number) => (report.value?.summary.average_satisfaction ?? 0) >= i - 0.5

// Get rating color class
const getRatingClass = (rating: number | null) => {
  if (rating === null) return ''
  if (rating >= 4.5) return 'excellent'
  if (rating >= 4) return 'good'
  if (rating >= 3) return 'average'
  return 'poor'
}

watch([selectedBranch, selectedPeriod], () => {
  loadReport()
})

onMounted(async () => {
  await Promise.all([
    fetchBranches(),
    loadReport()
  ])
})
</script>

<template>
  <div class="page">
    <header class="page-header rise">
      <div>
        <NuxtLink to="/reports" class="crumb">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6" /></svg>
          報表中心
        </NuxtLink>
        <h1 class="page-header__title">教練績效報表</h1>
        <p class="page-header__subtitle">
          追蹤教練授課表現、學員滿意度與各項績效指標<template v-if="report"> · 報表期間 {{ report.period.start_date }} ~ {{ report.period.end_date }}</template>
        </p>
      </div>
      <div class="page-header__actions header-actions">
        <select v-model="selectedBranch" class="select select--pill">
          <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
          <option v-for="branch in branches" :key="branch.id" :value="branch.id">
            {{ branch.name }}
          </option>
        </select>
        <div class="segmented">
          <button
            v-for="period in [
              { value: 'month', label: '本月' },
              { value: 'quarter', label: '本季' },
              { value: 'year', label: '本年' }
            ]"
            :key="period.value"
            :aria-pressed="selectedPeriod === period.value"
            @click="selectedPeriod = period.value as 'month' | 'quarter' | 'year'"
          >
            {{ period.label }}
          </button>
        </div>
        <button class="btn btn-primary" @click="exportReport('excel')">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5" /><path d="M12 15V3" />
          </svg>
          匯出 Excel
        </button>
      </div>
    </header>

    <div v-if="loading" class="bento">
      <div class="skeleton span-5" style="height: 230px; border-radius: var(--radius-xl)" />
      <div class="skeleton span-7" style="height: 230px; border-radius: var(--radius-xl)" />
    </div>

    <div v-else-if="report" class="bento">
      <section class="card--ink hero span-5 rise" style="--i: 1">
        <div class="cap-row"><span class="eyebrow">平均滿意度</span><span class="caption">滿分 5 分</span></div>
        <div class="hero-score">
          <span class="display-number">{{ formatRating(report.summary.average_satisfaction) }}</span>
          <div class="stars" aria-hidden="true">
            <svg v-for="i in 5" :key="i" :class="{ off: !starFill(i) }" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" /></svg>
          </div>
        </div>
      </section>

      <div class="span-7 trio rise" style="--i: 2">
        <section class="card card-pad">
          <span class="stat__label"><span class="stat__icon"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg></span>活躍教練</span>
          <div><div class="big">{{ formatNumber(report.summary.total_coaches) }}</div><span class="caption">有授課或帶學員</span></div>
        </section>
        <section class="card card-pad">
          <span class="stat__label"><span class="stat__icon" style="background: var(--color-success-light); color: var(--color-success-ink)"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><path d="m9 11 3 3L22 4" /></svg></span>總授課堂數</span>
          <div><div class="big">{{ formatNumber(report.summary.total_classes_taught) }}</div><span class="caption">已完成課程</span></div>
        </section>
        <section class="card card-pad">
          <span class="stat__label"><span class="stat__icon" style="background: rgba(175, 82, 222, 0.12); color: #8944ab"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg></span>總學員數</span>
          <div><div class="big">{{ formatNumber(report.summary.total_students) }}</div><span class="caption">指派學員</span></div>
        </section>
      </div>

      <div v-if="sortedCoaches.length" class="span-12 cgrid">
        <article
          v-for="(coach, idx) in sortedCoaches"
          :key="coach.coach_id"
          class="card card-pad cc rise"
          :style="{ '--i': Math.min(idx + 3, 9) }"
          @click="openDetail(coach)"
        >
          <div class="cc__top">
            <span class="avatar avatar--md" :class="avatarTones[idx % avatarTones.length]">{{ coach.coach_name.charAt(0) }}</span>
            <div>
              <div class="cc__name">{{ coach.coach_name }}</div>
              <div class="caption">{{ coach.coach_code }} · {{ coach.branch_name }}</div>
            </div>
            <div class="cc__score">
              <b :style="{ color: ratingColor(coach.metrics.satisfaction_rating) }">{{ formatRating(coach.metrics.satisfaction_rating) }}</b>
              <span>滿意度</span>
            </div>
          </div>

          <div class="cc__m">
            <div><b>{{ formatNumber(coach.metrics.classes_taught) }}</b><span>授課堂數</span></div>
            <div><b>{{ formatNumber(coach.metrics.total_students) }}</b><span>學員數</span></div>
            <div><b>{{ formatPercent(coach.metrics.attendance_rate) }}</b><span>出席率</span></div>
          </div>

          <div class="cc__att">
            出席率
            <div class="progress"><span :style="{ width: `${Math.min(coach.metrics.attendance_rate ?? 0, 100)}%`, background: attendanceColor(coach.metrics.attendance_rate) }" /></div>
            <b>{{ formatPercent(coach.metrics.attendance_rate) }}</b>
          </div>

          <div v-if="coach.details.classes_by_category.length > 0" class="cc__tags">
            <span
              v-for="(cat, ci) in coach.topCategories"
              :key="cat.category"
              class="badge"
              :class="ci === 0 ? badgeTones[idx % badgeTones.length] : ''"
            >
              {{ getCategoryLabel(cat.category) }} ({{ cat.count }})
            </span>
          </div>
        </article>
      </div>

      <div v-else class="span-12 card empty-state">
        <div class="empty-state__art">
          <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /></svg>
        </div>
        <p class="empty-state__title">此期間內無教練活動紀錄</p>
      </div>
    </div>

    <div v-else class="empty-state card">
      <div class="empty-state__art">
        <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18" /><path d="m19 9-5 5-4-4-3 3" /></svg>
      </div>
      <p class="empty-state__title">無法載入報表資料</p>
      <button class="btn btn-secondary" @click="loadReport">重新載入</button>
    </div>

    <!-- Detail Modal -->
    <Teleport to="body">
      <div v-if="showDetail && selectedCoach" class="modal-overlay" @click.self="closeDetail">
        <div class="detail-modal">
          <div class="modal-header">
            <div class="modal-coach-info">
              <div class="modal-avatar">
                {{ selectedCoach.coach_name.charAt(0) }}
              </div>
              <div>
                <h3>{{ selectedCoach.coach_name }}</h3>
                <span>{{ selectedCoach.job_title }} · {{ selectedCoach.branch_name }}</span>
              </div>
            </div>
            <button class="close-btn" @click="closeDetail">
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="18" x2="6" y1="6" y2="18" /><line x1="6" x2="18" y1="6" y2="18" />
              </svg>
            </button>
          </div>

          <div class="modal-content">
            <div class="detail-section">
              <h4>績效指標</h4>
              <div class="detail-metrics">
                <div class="detail-metric">
                  <span class="detail-metric-label">授課堂數</span>
                  <span class="detail-metric-value">{{ formatNumber(selectedCoach.metrics.classes_taught) }}</span>
                </div>
                <div class="detail-metric">
                  <span class="detail-metric-label">學員數</span>
                  <span class="detail-metric-value">{{ formatNumber(selectedCoach.metrics.total_students) }}</span>
                </div>
                <div class="detail-metric">
                  <span class="detail-metric-label">滿意度</span>
                  <span class="detail-metric-value" :class="getRatingClass(selectedCoach.metrics.satisfaction_rating)">
                    {{ formatRating(selectedCoach.metrics.satisfaction_rating) }}
                    <small v-if="selectedCoach.metrics.review_count > 0">({{ selectedCoach.metrics.review_count }} 則評價)</small>
                  </span>
                </div>
                <div class="detail-metric">
                  <span class="detail-metric-label">出席率</span>
                  <span class="detail-metric-value">{{ formatPercent(selectedCoach.metrics.attendance_rate) }}</span>
                </div>
                <div class="detail-metric">
                  <span class="detail-metric-label">建立筆記</span>
                  <span class="detail-metric-value">{{ formatNumber(selectedCoach.metrics.notes_created) }}</span>
                </div>
                <div class="detail-metric">
                  <span class="detail-metric-label">教案數量</span>
                  <span class="detail-metric-value">{{ formatNumber(selectedCoach.metrics.lesson_plans_created) }}</span>
                </div>
              </div>
            </div>

            <div v-if="selectedCoach.details.classes_by_category.length > 0" class="detail-section">
              <h4>課程類別分布</h4>
              <div class="category-bars">
                <div
                  v-for="cat in selectedCoach.details.classes_by_category"
                  :key="cat.category"
                  class="category-bar-item"
                >
                  <div class="category-bar-label">
                    <span>{{ getCategoryLabel(cat.category) }}</span>
                    <span>{{ cat.count }} 堂</span>
                  </div>
                  <div class="category-bar">
                    <div
                      class="category-bar-fill"
                      :style="{ width: `${(cat.count / selectedCoach.metrics.classes_taught) * 100}%` }"
                    ></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.crumb { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: var(--color-text-secondary); text-decoration: none; }
.crumb:hover { color: var(--color-accent); }
.header-actions { align-items: center; flex-wrap: wrap; }
.select--pill { width: auto; min-width: 132px; height: 40px; border-radius: var(--radius-full); font-size: 14px; font-weight: 500; }
.cap-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.hero { display: flex; flex-direction: column; justify-content: space-between; min-height: 230px; }
.hero-score { display: flex; align-items: flex-end; gap: 16px; }
.stars { display: flex; gap: 3px; color: #ffd60a; margin-bottom: 10px; }
.stars svg { fill: currentColor; }
.stars .off { fill: none; color: rgba(255, 255, 255, 0.3); }
.trio { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
.trio .card { display: flex; flex-direction: column; justify-content: space-between; gap: 14px; }
.big { font-size: 44px; line-height: 1; font-weight: 700; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
.cgrid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
.cc { display: flex; flex-direction: column; gap: 16px; cursor: pointer; transition: box-shadow var(--duration-normal) var(--ease-out), transform var(--duration-fast) var(--ease-out); }
.cc:hover { box-shadow: var(--shadow-lg); transform: translateY(-1px); }
.cc__top { display: flex; align-items: center; gap: 12px; }
.cc__name { font-weight: 600; }
.cc__score { margin-left: auto; text-align: right; }
.cc__score b { display: block; font-size: 30px; line-height: 1; font-weight: 700; letter-spacing: -0.02em; }
.cc__score span { font-size: 11px; color: var(--color-text-secondary); }
.cc__m { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; padding: 12px 0; border-top: 1px solid var(--color-divider); border-bottom: 1px solid var(--color-divider); }
.cc__m div { display: flex; flex-direction: column; }
.cc__m b { font-size: 20px; font-variant-numeric: tabular-nums; }
.cc__m span { font-size: 12px; color: var(--color-text-secondary); }
.cc__att { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--color-text-secondary); }
.cc__att .progress { flex: 1; height: 8px; }
.cc__att b { color: var(--color-text-primary); min-width: 36px; text-align: right; }
.cc__tags { display: flex; gap: 6px; flex-wrap: wrap; }
@media (max-width: 1100px) { .cgrid { grid-template-columns: repeat(2, 1fr); } .trio { grid-template-columns: 1fr; } }
@media (max-width: 700px) { .cgrid { grid-template-columns: 1fr; } }

/* Detail modal */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: var(--space-lg);
}

.detail-modal {
  background: var(--color-bg-primary);
  border-radius: var(--radius-xl);
  width: 100%;
  max-width: 500px;
  max-height: 90vh;
  overflow-y: auto;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-lg);
  border-bottom: 1px solid var(--color-border);
}

.modal-coach-info {
  display: flex;
  gap: var(--space-md);
  align-items: center;
}

.modal-avatar {
  width: 48px;
  height: 48px;
  border-radius: var(--radius-full);
  background: linear-gradient(135deg, var(--color-accent), #5856d6);
  color: white;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  font-weight: 600;
}

.modal-coach-info h3 {
  font-size: 18px;
  font-weight: 600;
  color: var(--color-text-primary);
  margin: 0 0 var(--space-xs) 0;
}

.modal-coach-info span {
  font-size: 13px;
  color: var(--color-text-secondary);
}

.close-btn {
  padding: var(--space-sm);
  background: transparent;
  border: none;
  color: var(--color-text-secondary);
  cursor: pointer;
  border-radius: var(--radius-md);
}

.close-btn:hover {
  background: var(--color-bg-secondary);
  color: var(--color-text-primary);
}

.modal-content {
  padding: var(--space-lg);
}

.detail-section {
  margin-bottom: var(--space-xl);
}

.detail-section:last-child {
  margin-bottom: 0;
}

.detail-section h4 {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-secondary);
  margin: 0 0 var(--space-md) 0;
}

.detail-metrics {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--space-md);
}

.detail-metric {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-sm);
  background: var(--color-bg-secondary);
  border-radius: var(--radius-md);
}

.detail-metric-label {
  font-size: 13px;
  color: var(--color-text-secondary);
}

.detail-metric-value {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.detail-metric-value.excellent {
  color: var(--color-success);
}

.detail-metric-value.good {
  color: #34c759;
}

.detail-metric-value.average {
  color: #ff9500;
}

.detail-metric-value.poor {
  color: var(--color-error);
}

.detail-metric-value small {
  font-size: 11px;
  font-weight: 400;
  color: var(--color-text-tertiary);
  margin-left: var(--space-xs);
}

.category-bars {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}

.category-bar-item {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.category-bar-label {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
  color: var(--color-text-primary);
}

.category-bar {
  height: 8px;
  background: var(--color-bg-tertiary);
  border-radius: var(--radius-full);
  overflow: hidden;
}

.category-bar-fill {
  height: 100%;
  background: var(--color-accent-fill);
  border-radius: var(--radius-full);
  transition: width var(--duration-normal) var(--ease-out);
}

/* Responsive */
@media (max-width: 1200px) {
  .summary-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}

@media (max-width: 768px) {
  .summary-grid {
    grid-template-columns: 1fr;
  }

  .page-header {
    flex-direction: column;
  }

  .header-actions {
    width: 100%;
    flex-direction: column;
    align-items: stretch;
  }

  .period-tabs {
    justify-content: center;
  }

  .coach-grid {
    grid-template-columns: 1fr;
  }

  .coach-metrics {
    grid-template-columns: repeat(2, 1fr);
  }
}
</style>
