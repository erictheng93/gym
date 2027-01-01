<script lang="ts">
const reviewDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'long',
  day: 'numeric'
})

const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '—'
  const date = new Date(dateStr)
  if (Number.isNaN(date.getTime())) return '—'
  return reviewDateFormatter.format(date)
}
</script>

<script setup lang="ts">
/**
 * 績效考核詳情頁面
 */
import { usePerformance, useHrAccess } from '~/composables/hr'
import type { ReviewRecord } from '~/composables/hr/usePerformance'
import { apiErrorMessage } from '~/utils/api-error'

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const toast = useToast()
const { confirm } = useConfirm()
const { canViewHr, canManagePayroll: canApproveReviews, canDecideReviews } = useHrAccess()

const reviewId = computed(() => route.params.reviewId as string)

const {
  currentReview,
  isLoading,
  fetchReview,
  updateReview,
  submitReview,
  approveReview,
  rejectReview,
  getStatusLabel,
  getStatusVariant,
  getReviewTypeLabel
} = usePerformance()

// currentReview outlives the page: never show the previous person's review
if (currentReview.value?.id !== reviewId.value) currentReview.value = null

// The write in flight; all the review's actions wait for it
const busy = ref<'' | 'save' | 'submit' | 'approve' | 'reject'>('')

const isEditing = ref(false)
const editForm = ref({
  score: null as number | null,
  comments: '',
  improvement_plan: ''
})

// Load data
const syncEditForm = () => {
  if (currentReview.value) {
    editForm.value = {
      score: currentReview.value.score,
      comments: currentReview.value.comments || '',
      improvement_plan: currentReview.value.improvement_plan || ''
    }
  }
}

onMounted(async () => {
  if (!canViewHr.value) return
  await fetchReview(reviewId.value)
  syncEditForm()
})

const { user } = useAuth()
const canEditDraft = computed(() => {
  const review = currentReview.value
  if (!canViewHr.value || review?.status !== 'DRAFT' || review.employee_id === user.value?.employeeId) return false
  return canApproveReviews.value || (!!user.value?.employeeId && review.reviewer_id === user.value.employeeId)
})
const canDecide = computed(() => canDecideReviews.value && currentReview.value?.status === 'SUBMITTED'
  && currentReview.value.employee_id !== user.value?.employeeId
  && !currentReview.value.created_by_me
  && (!user.value?.employeeId || currentReview.value.reviewer_id !== user.value.employeeId))

// Show what the write returned; it carries every field that a write can change
const applyRecord = (record: ReviewRecord) => {
  const review = currentReview.value
  if (!review || review.id !== record.id) return
  Object.assign(review, {
    status: record.status ?? review.status,
    score: record.overallScore == null ? null : Number(record.overallScore),
    comments: record.reviewerComments,
    improvement_plan: record.improvementPlan,
    reviewer_id: record.reviewerId
  })
  syncEditForm()
}

const runWrite = async (action: 'save' | 'submit' | 'approve' | 'reject', write: () => Promise<ReviewRecord>,
  done: string, failed: string) => {
  if (busy.value) return false
  busy.value = action
  try {
    applyRecord(await write())
    toast.success(done)
    return true
  } catch (error) {
    toast.error(apiErrorMessage(error, failed))
    return false
  } finally {
    busy.value = ''
  }
}

// Save edits
const saveEdits = async () => {
  const saved = await runWrite('save', () => updateReview(reviewId.value, {
    score: editForm.value.score !== null && String(editForm.value.score) !== '' ? Number(editForm.value.score) : null,
    comments: editForm.value.comments,
    improvement_plan: editForm.value.improvement_plan
  }), '考核更新成功', '更新失敗')
  if (saved) isEditing.value = false
}

// Submit for approval
const handleSubmit = async () => {
  if (busy.value) return
  const confirmed = await confirm({
    title: '提交審核',
    message: '確定要提交此考核嗎？提交後無法再修改。',
    confirmText: '確定提交',
    confirmVariant: 'primary'
  })

  if (confirmed) await runWrite('submit', () => submitReview(reviewId.value), '考核已提交', '提交失敗')
}

// Approve review
const handleApprove = async () => {
  if (busy.value) return
  const confirmed = await confirm({
    title: '核准考核',
    message: '確定要核准此考核嗎？',
    confirmText: '確定核准',
    confirmVariant: 'primary'
  })

  if (confirmed) await runWrite('approve', () => approveReview(reviewId.value), '考核已核准', '核准失敗')
}

// Reject review
const rejectReason = ref('')
const showRejectModal = ref(false)

const handleReject = async () => {
  if (!rejectReason.value.trim()) {
    toast.warning('請填寫退回原因')
    return
  }

  if (await runWrite('reject', () => rejectReview(reviewId.value, rejectReason.value), '考核已退回', '退回失敗')) {
    showRejectModal.value = false
    rejectReason.value = ''
  }
}

// Overall score (API sends decimal strings) and its rating
const scoreNum = computed(() => {
  const s = currentReview.value?.score
  return s == null || Number.isNaN(Number(s)) ? null : Number(s)
})
const rating = computed(() => {
  const s = scoreNum.value
  if (s === null) return null
  if (s >= 80) return { label: '優秀', cls: 'badge-success' }
  if (s >= 60) return { label: '合格', cls: 'badge-warning' }
  return { label: '待改進', cls: 'badge-error' }
})
const RING_BIG = 2 * Math.PI * 67
const RING_KPI = 2 * Math.PI * 28.5
const ringOffset = (len: number, pct: number) => len * (1 - Math.min(100, Math.max(0, pct)) / 100)
const ringColor = (pct: number) =>
  pct >= 80 ? 'var(--color-success)' : pct >= 60 ? 'var(--color-warning)' : 'var(--color-error)'

// Contract §5: per-KPI score = achievement (percent, clamped for display); tolerate missing fields
const kpis = computed(() => {
  const list = currentReview.value?.kpi_data
  if (!Array.isArray(list)) return []
  return list.map((k) => {
    const a = k.achievement
    const has = typeof a === 'number' && Number.isFinite(a)
    return { ...k, has, pct: has ? Math.round(Math.min(100, Math.max(0, a))) : 0 }
  })
})

const typeBadge: Record<string, string> = { MONTHLY: 'badge-info', QUARTERLY: 'badge-purple', ANNUAL: 'badge-warning' }
</script>

<template>
  <PageContainer class="page">
    <PageHeader
      :title="currentReview?.employee?.full_name ? `${currentReview.employee.full_name} 的考核` : '載入中...'"
      description="績效考核詳情"
      back-to="/hr/performance"
    >
      <template #actions>
        <template v-if="canEditDraft">
          <button class="btn btn-secondary" :disabled="!!busy || isLoading" @click="isEditing = !isEditing">
            {{ isEditing ? '取消編輯' : '編輯' }}
          </button>
          <button class="btn btn-primary" :disabled="!!busy" @click="handleSubmit">
            {{ busy === 'submit' ? '提交中…' : '提交審核' }}
          </button>
        </template>
        <template v-if="canDecide">
          <button class="btn btn-danger" :disabled="!!busy" @click="showRejectModal = true">
            退回
          </button>
          <button class="btn btn-primary" :disabled="!!busy" @click="handleApprove">
            {{ busy === 'approve' ? '核准中…' : '核准' }}
          </button>
        </template>
      </template>
    </PageHeader>

    <EmptyState
      v-if="!canViewHr"
      title="無權限"
      description="績效考核僅限管理員與店長檢視"
      icon="alert-circle"
    />

    <LoadingState v-else-if="isLoading && !currentReview" />

    <template v-else-if="currentReview">
      <div class="bento">
        <!-- Score -->
        <section class="card--ink rv-ink span-5 rise" style="--i: 1">
          <span v-if="!isEditing" class="ringbox" style="--size: 148px; --stroke: 14px">
            <svg class="ring" viewBox="0 0 148 148" style="--size: 148px; --stroke: 14px" aria-hidden="true">
              <circle class="ring-track" cx="74" cy="74" r="67" style="stroke: rgba(255, 255, 255, 0.14)" />
              <circle
                v-if="scoreNum !== null"
                class="ring-fill"
                cx="74"
                cy="74"
                r="67"
                :stroke-dasharray="RING_BIG"
                :stroke-dashoffset="ringOffset(RING_BIG, scoreNum)"
                :style="{ '--len': RING_BIG, stroke: '#30d158' }"
              />
            </svg>
          </span>
          <div>
            <span class="eyebrow">考核分數</span>
            <div v-if="isEditing" class="rv-edit">
              <FormInput
                v-model="editForm.score"
                type="number"
                :min="0"
                :max="100"
                placeholder="0-100"
                class="score-input"
              />
              <span class="rv-max">/ 100</span>
            </div>
            <template v-else>
              <h2>
                <template v-if="scoreNum !== null">{{ scoreNum }}</template>
                <template v-else>—</template>
                <span class="rv-max">/ 100</span>
              </h2>
              <span v-if="rating" class="badge badge--dot" :class="rating.cls">{{ rating.label }}</span>
            </template>
          </div>
        </section>

        <!-- Employee -->
        <section class="card card-pad span-7 rise" style="--i: 2">
          <div class="card-title-row">
            <span class="stat__icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /></svg>
            </span>
            <h2 class="card__title">員工資訊</h2>
            <AppBadge
              class="rv-status"
              :label="getStatusLabel(currentReview.status)"
              :variant="getStatusVariant(currentReview.status)"
            />
          </div>
          <div class="person">
            <span class="avatar avatar--lavender avatar--lg">{{ (currentReview.employee?.full_name || '?').charAt(0) }}</span>
            <span>
              <b class="person__name">{{ currentReview.employee?.full_name }}</b>
              <small>{{ [currentReview.employee?.employee_code, currentReview.employee?.job_title?.name, currentReview.employee?.branch?.name].filter(Boolean).join(' · ') }}</small>
            </span>
          </div>
          <dl class="kv-grid">
            <div>
              <dt>考核期間</dt>
              <dd>{{ currentReview.review_period }}</dd>
            </div>
            <div>
              <dt>考核類型</dt>
              <dd>
                <span class="badge" :class="typeBadge[currentReview.review_type] || 'badge-info'">
                  {{ getReviewTypeLabel(currentReview.review_type) }}
                </span>
              </dd>
            </div>
            <div>
              <dt>建立日期</dt>
              <dd>{{ formatDate(currentReview.date_created) }}</dd>
            </div>
          </dl>
        </section>

        <!-- KPI achievement -->
        <section v-if="kpis.length" class="card card-pad span-12 rise" style="--i: 3">
          <div class="card-title-row">
            <span class="stat__icon rv-kpi-ic">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></svg>
            </span>
            <h2 class="card__title">KPI 達成</h2>
          </div>
          <div class="kpi-grid">
            <div v-for="k in kpis" :key="k.id || k.name" class="kpi">
              <span class="ringbox" style="--size: 64px; --stroke: 7px">
                <svg class="ring" viewBox="0 0 64 64" style="--size: 64px; --stroke: 7px" aria-hidden="true">
                  <circle class="ring-track" cx="32" cy="32" r="28.5" />
                  <circle
                    v-if="k.has"
                    class="ring-fill"
                    cx="32"
                    cy="32"
                    r="28.5"
                    :stroke-dasharray="RING_KPI"
                    :stroke-dashoffset="ringOffset(RING_KPI, k.pct)"
                    :style="{ '--len': RING_KPI, stroke: ringColor(k.pct) }"
                  />
                </svg>
                <span class="kpi__n">{{ k.has ? k.pct : '—' }}</span>
              </span>
              <span>
                <b>{{ k.name }}</b>
                <small>權重 {{ k.weight }}%<template v-if="k.has"> · 達成 {{ Math.round(k.achievement ?? 0) }}%</template></small>
              </span>
            </div>
          </div>
        </section>

        <!-- Comments -->
        <section class="card card-pad span-6 rise" style="--i: 4">
          <div class="card__header"><h2 class="card__title">考核評語</h2></div>
          <FormTextarea
            v-if="isEditing"
            v-model="editForm.comments"
            :rows="4"
            placeholder="輸入考核評語..."
          />
          <p v-else-if="currentReview.comments" class="prose">{{ currentReview.comments }}</p>
          <p v-else class="content-empty">尚無評語</p>
        </section>

        <!-- Improvement Plan -->
        <section class="card card-pad span-6 rise" style="--i: 5">
          <div class="card__header"><h2 class="card__title">改善計劃</h2></div>
          <FormTextarea
            v-if="isEditing"
            v-model="editForm.improvement_plan"
            :rows="4"
            placeholder="輸入改善計劃..."
          />
          <p v-else-if="currentReview.improvement_plan" class="prose">{{ currentReview.improvement_plan }}</p>
          <p v-else class="content-empty">尚無改善計劃</p>
        </section>

        <div v-if="isEditing" class="edit-actions span-12">
          <button class="btn btn-secondary" @click="isEditing = false">取消</button>
          <button class="btn btn-primary" :disabled="!!busy" @click="saveEdits">{{ busy === 'save' ? '儲存中…' : '儲存變更' }}</button>
        </div>
      </div>
    </template>

    <EmptyState
      v-else
      title="找不到考核"
      description="此考核不存在或已被刪除"
      icon="clipboard"
      action-label="返回列表"
      action-to="/hr/performance"
    />

    <!-- Reject Modal -->
    <AppModal
      v-model="showRejectModal"
      title="退回考核"
    >
      <FormTextarea
        v-model="rejectReason"
        label="退回原因"
        :rows="3"
        placeholder="請說明退回原因..."
        required
      />
      <template #footer>
        <button class="btn btn-secondary" @click="showRejectModal = false">取消</button>
        <button class="btn btn-danger" :disabled="!!busy" @click="handleReject">{{ busy === 'reject' ? '退回中…' : '確定退回' }}</button>
      </template>
    </AppModal>
  </PageContainer>
</template>

<style scoped>
.rv-ink { display: flex; align-items: center; gap: 28px; padding: 28px; }
.rv-ink h2 { font-size: var(--fs-title-1); margin: 8px 0 4px; color: #fff; font-variant-numeric: tabular-nums; }
.rv-max { font-size: 18px; font-weight: 600; opacity: 0.6; }
.rv-edit { display: flex; align-items: baseline; gap: 8px; margin-top: 8px; }
.rv-ink .badge-success { background: rgba(48, 209, 88, 0.18); color: #30d158; }
.rv-ink .badge-warning { background: rgba(255, 159, 10, 0.2); color: #ffb340; }
.rv-ink .badge-error { background: rgba(255, 69, 58, 0.2); color: #ff6961; }
.score-input { width: 110px; font-size: 28px; text-align: center; }

.ringbox { position: relative; width: var(--size); height: var(--size); flex-shrink: 0; }
.ringbox .ring { display: block; transform: rotate(-90deg); }
.ringbox > span { position: absolute; inset: 0; display: grid; place-items: center; font-weight: 700; font-variant-numeric: tabular-nums; }

.card-title-row { display: flex; align-items: center; gap: 10px; margin-bottom: 18px; }
.card-title-row .stat__icon { width: 32px; height: 32px; border-radius: 10px; }
.rv-kpi-ic { background: var(--color-success-light); color: var(--color-success-ink); }
.rv-status { margin-left: auto; }

.person { display: flex; align-items: center; gap: 12px; min-width: 0; margin-bottom: 18px; }
.person__name { display: block; font-size: 20px; font-weight: 600; line-height: 1.3; }
.person small { display: block; color: var(--color-text-secondary); font-size: 12px; }

.kv-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 20px 16px; margin: 0; }
.kv-grid > div { display: flex; flex-direction: column; gap: 3px; }
.kv-grid dt { font-size: 12px; font-weight: 500; color: var(--color-text-secondary); }
.kv-grid dd { margin: 0; font-size: 15px; font-weight: 500; font-variant-numeric: tabular-nums; }

.kpi-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.kpi { display: flex; align-items: center; gap: 16px; padding: 16px; border-radius: var(--radius-lg); background: var(--color-bg-quaternary); }
.kpi b { display: block; font-size: var(--fs-body); font-weight: 600; }
.kpi small { color: var(--color-text-secondary); font-size: 12px; }
.kpi__n { font-size: 18px; }

.prose { margin: 0; font-size: var(--fs-body); line-height: 1.7; white-space: pre-line; }
.content-empty { font-size: 14px; color: var(--color-text-secondary); }
.edit-actions { display: flex; justify-content: flex-end; gap: var(--space-md); }

@media (max-width: 900px) {
  .rv-ink { flex-wrap: wrap; }
  .kpi-grid, .kv-grid { grid-template-columns: 1fr; }
}
</style>
