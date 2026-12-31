<script lang="ts">
const CAMPAIGN_DATE_FORMATTER = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric'
})


const formatDate = (dateStr: string | null) => {
  if (!dateStr) return '—'
  // date-only strings (YYYY-MM-DD) are shown as that calendar day, not shifted by the timezone
  return CAMPAIGN_DATE_FORMATTER.format(new Date(`${dateStr.slice(0, 10)}T00:00:00`))
}

const TYPE_BADGE: Record<string, string> = {
  PROMOTION: 'badge-warning',
  SEASONAL: 'badge-success',
  REFERRAL: 'badge-accent',
  MEMBERSHIP: 'badge-purple',
  EVENT: 'badge-teal'
}

const DAY_MS = 86_400_000
const dayNum = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)
const shortDay = (iso: string) => iso.slice(5, 10).replace('-', '/')

</script>

<script setup lang="ts">
/**
 * 行銷活動詳情頁面
 */
import { toLocalDateString, formatCurrency, formatNumber } from '@gym-nexus/shared/utils'
import type { ApiCampaign, CampaignRoi } from '~/composables/useCampaigns'

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const toast = useToast()
const { confirm } = useConfirm()

const campaignId = computed(() => route.params.campaignId as string)

const {
  currentCampaign: storedCampaign,
  isLoading,
  fetchCampaign,
  updateCampaign,
  deleteCampaign,
  getCampaignResults,
  getCampaignState,
  getStatusLabel,
  getStatusVariant,
  getTypeLabel
} = useCampaigns()

// The state outlives the page: never show the campaign of the previous visit
const currentCampaign = computed(() => storedCampaign.value?.id === campaignId.value ? storedCampaign.value : null)

const isToggling = ref(false)
const isDeleting = ref(false)

// PATCH returns the row without branch / createdBy: merge only what the write changed
const applyResult = (id: string, fields: Partial<ApiCampaign>) => {
  if (storedCampaign.value?.id === id) Object.assign(storedCampaign.value, fields)
}

const isEditing = ref(false)
const isSaving = ref(false)
const editForm = ref({
  name: '',
  description: '',
  budget: null as number | string | null,
  actualCost: null as number | string | null
})

// Contract §2; stays null (section hidden) until the backend answers
const results = ref<CampaignRoi | null>(null)
const loadResults = async () => {
  const next = await getCampaignResults(campaignId.value)
  if (next) results.value = next
}
const fmtMoney = (n: number | null | undefined) => (n == null ? '—' : formatCurrency(n))
const fmtPercent = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n * 100)}%`)

const today = toLocalDateString()
const period = computed(() => {
  const c = currentCampaign.value
  if (!c) return null
  const total = Math.round((dayNum(c.endDate) - dayNum(c.startDate)) / DAY_MS) + 1
  if (!Number.isFinite(total) || total <= 0) return null
  const elapsed = Math.min(total, Math.max(0, Math.round((dayNum(today) - dayNum(c.startDate)) / DAY_MS) + 1))
  return { total, elapsed, remaining: total - elapsed, percent: Math.round((elapsed / total) * 100) }
})

const campaignState = computed(() => currentCampaign.value ? getCampaignState(currentCampaign.value) : null)

const resetEditForm = () => {
  if (!currentCampaign.value) return
  editForm.value = {
    name: currentCampaign.value.name,
    description: currentCampaign.value.description || '',
    budget: currentCampaign.value.budget !== null ? Number(currentCampaign.value.budget) : null,
    actualCost: currentCampaign.value.actualCost != null ? Number(currentCampaign.value.actualCost) : null
  }
}

const startEdit = () => {
  resetEditForm()
  isEditing.value = true
}

const cancelEdit = () => {
  isEditing.value = false
  resetEditForm()
}

// Load data
onMounted(async () => {
  await Promise.all([
    fetchCampaign(campaignId.value).then(() => { if (!isEditing.value) resetEditForm() }),
    loadResults()
  ])
})

// Save edits
const saveEdits = async () => {
  if (isSaving.value) return
  isSaving.value = true
  try {
    // updateCampaign shows the backend's error itself and returns null on failure
    const id = campaignId.value
    const result = await updateCampaign(id, {
      name: editForm.value.name,
      description: editForm.value.description,
      budget: editForm.value.budget === null || editForm.value.budget === '' ? '' : Number(editForm.value.budget),
      actualCost: editForm.value.actualCost === null || editForm.value.actualCost === '' ? '' : Number(editForm.value.actualCost)
    })
    if (!result) return
    toast.success('活動更新成功')
    applyResult(id, { name: result.name, description: result.description, budget: result.budget, actualCost: result.actualCost })
    isEditing.value = false
    void loadResults()
  } finally {
    isSaving.value = false
  }
}

// Enable / disable (PATCH isActive)
const handleToggleActive = async () => {
  const campaign = currentCampaign.value
  if (!campaign || isToggling.value) return
  const enable = campaign.isActive === false
  const actionText = enable ? '啟用' : '停用'

  const confirmed = await confirm({
    title: `${actionText}活動`,
    message: `確定要${actionText}此活動嗎？`,
    confirmText: `確定${actionText}`,
    confirmVariant: enable ? 'primary' : 'danger'
  })
  if (!confirmed || isToggling.value) return

  isToggling.value = true
  try {
    const result = await updateCampaign(campaign.id, { isActive: enable })
    if (!result) return
    applyResult(campaign.id, { isActive: result.isActive })
    toast.success(`活動已${actionText}`)
  } finally {
    isToggling.value = false
  }
}

// Permanent delete (admin only)
const handleDelete = async () => {
  const confirmed = await confirm({
    title: '刪除活動',
    message: '確定要刪除此活動嗎？刪除後無法復原。',
    confirmText: '確定刪除',
    confirmVariant: 'danger'
  })

  if (!confirmed || isDeleting.value) return

  isDeleting.value = true
  try {
    const deleted = await deleteCampaign(campaignId.value)
    if (!deleted) return
    toast.success('活動已刪除')
    await navigateTo('/marketing/campaigns')
  } finally {
    isDeleting.value = false
  }
}
</script>

<template>
  <div class="page">
    <PageHeader
      :title="currentCampaign?.name || '活動詳情'"
      :description="currentCampaign?.description || '活動詳情'"
      back-to="/marketing/campaigns"
    >
      <template v-if="campaignState" #subtitle>
        <div class="sub-badges">
          <AppBadge :label="getStatusLabel(campaignState)" :variant="getStatusVariant(campaignState)" />
          <span class="badge" :class="TYPE_BADGE[currentCampaign?.campaignType ?? '']">
            {{ getTypeLabel(currentCampaign?.campaignType) }}
          </span>
        </div>
      </template>
      <template #actions>
        <button
          v-if="!isEditing && currentCampaign"
          class="btn btn-secondary"
          :disabled="isToggling || isDeleting"
          @click="startEdit"
        >
          編輯
        </button>
        <button
          v-if="!isEditing && currentCampaign"
          class="btn btn-tinted-gray"
          :disabled="isToggling || isDeleting"
          @click="handleToggleActive"
        >
          {{ isToggling ? '處理中...' : currentCampaign.isActive === false ? '啟用' : '停用' }}
        </button>
        <button
          v-if="!isEditing && currentCampaign"
          class="btn btn-danger"
          :disabled="isToggling || isDeleting"
          @click="handleDelete"
        >
          {{ isDeleting ? '刪除中...' : '刪除' }}
        </button>
      </template>
    </PageHeader>

    <LoadingState v-if="isLoading && !currentCampaign" />

    <div v-else-if="currentCampaign" class="bento">
      <section class="card--ink ink span-6">
        <div>
          <span class="eyebrow">活動預算</span>
          <div class="ink__num">
            <span class="display-number">
              <template v-if="currentCampaign.budget"><small class="cur">NT$</small>{{ formatNumber(Number(currentCampaign.budget)) }}</template>
              <template v-else>—</template>
            </span>
          </div>
        </div>
        <div class="ink__foot">
          <div><span class="caption">適用分店</span><strong>{{ currentCampaign.branch?.name || '全部分店' }}</strong></div>
          <div v-if="currentCampaign.targetAudience"><span class="caption">目標會員</span><strong>{{ currentCampaign.targetAudience }}</strong></div>
        </div>
      </section>

      <template v-if="period">
        <section class="card card-pad kpi span-3">
          <span class="kpi__cap">活動天數</span>
          <div><span class="display-number">{{ period.total }}<small>天</small></span></div>
          <span class="kpi__cap num">{{ shortDay(currentCampaign.startDate) }} ~ {{ shortDay(currentCampaign.endDate) }}</span>
        </section>
        <section class="card card-pad kpi span-3">
          <span class="kpi__cap">剩餘天數</span>
          <div><span class="display-number kpi__remain">{{ period.remaining }}<small>天</small></span></div>
          <span class="kpi__cap">已進行 {{ period.percent }}%</span>
        </section>

        <section class="card card-pad span-12">
          <div class="card__header">
            <h2 class="card__title">活動期間</h2>
            <span class="badge badge-accent">第 {{ period.elapsed }} 天 / {{ period.total }} 天</span>
          </div>
          <div class="prog">
            <div class="prog__fill" :style="{ width: `${period.percent}%` }" />
            <div v-if="period.elapsed > 0 && period.remaining > 0" class="prog__now" :style="{ left: `${period.percent}%` }">
              <b>今天 {{ shortDay(today) }}</b><i />
            </div>
          </div>
          <div class="prog__dates">
            <span><b>{{ formatDate(currentCampaign.startDate) }}</b>開始</span>
            <span class="prog__end"><b>{{ formatDate(currentCampaign.endDate) }}</b>結束</span>
          </div>
        </section>
      </template>

      <section v-if="results" class="card card-pad span-12" data-testid="campaign-results">
        <div class="card__header">
          <h2 class="card__title">活動成效</h2>
        </div>
        <div class="res">
          <div><small>營收貢獻</small><b class="num">{{ fmtMoney(results.revenue) }}</b></div>
          <div><small>實際花費</small><b class="num">{{ fmtMoney(results.cost) }}</b></div>
          <div><small>投資報酬率</small><b class="num">{{ fmtPercent(results.roi) }}</b></div>
          <div><small>名單數</small><b class="num">{{ results.leads ?? '—' }}</b></div>
          <div><small>轉換會員</small><b class="num">{{ results.conversions ?? '—' }}</b></div>
          <div><small>轉換率</small><b class="num">{{ fmtPercent(results.conversionRate) }}</b></div>
          <div><small>優惠券使用</small><b class="num">{{ results.couponRedemptions ?? '—' }}</b></div>
          <div><small>單筆名單成本</small><b class="num">{{ fmtMoney(results.costPerLead) }}</b></div>
          <div><small>單筆轉換成本</small><b class="num">{{ fmtMoney(results.costPerConversion) }}</b></div>
        </div>
      </section>

      <section class="card card-pad span-12">
        <div class="card__header"><h2 class="card__title">活動資訊</h2></div>

        <div v-if="isEditing" class="edit-form">
          <FormInput v-model="editForm.name" label="活動名稱" />
          <FormTextarea v-model="editForm.description" label="活動說明" :rows="3" />
          <div class="edit-row">
            <FormInput v-model="editForm.budget" label="預算" type="number" />
            <FormInput v-model="editForm.actualCost" label="實際花費" type="number" />
          </div>
          <div class="edit-actions">
            <button class="btn btn-tinted-gray" :disabled="isSaving" @click="cancelEdit">取消</button>
            <button class="btn btn-primary" :disabled="isSaving" @click="saveEdits">
              {{ isSaving ? '儲存中...' : '儲存' }}
            </button>
          </div>
        </div>

        <div v-else class="info">
          <div class="info__row">
            <small>類型</small>
            <span class="badge" :class="TYPE_BADGE[currentCampaign.campaignType ?? '']">{{ getTypeLabel(currentCampaign.campaignType) }}</span>
          </div>
          <div v-if="campaignState" class="info__row">
            <small>狀態</small>
            <AppBadge :label="getStatusLabel(campaignState)" :variant="getStatusVariant(campaignState)" />
          </div>
          <div class="info__row">
            <small>活動期間</small>
            <b class="num">{{ formatDate(currentCampaign.startDate) }} ~ {{ formatDate(currentCampaign.endDate) }}</b>
          </div>
          <div class="info__row">
            <small>預算</small>
            <b class="num">{{ currentCampaign.budget ? formatCurrency(currentCampaign.budget) : '—' }}</b>
          </div>
          <div class="info__row">
            <small>實際花費</small>
            <b class="num">{{ currentCampaign.actualCost ? formatCurrency(currentCampaign.actualCost) : '—' }}</b>
          </div>
          <div class="info__row">
            <small>適用分店</small>
            <b>{{ currentCampaign.branch?.name || '全部分店' }}</b>
          </div>
          <div v-if="currentCampaign.targetAudience" class="info__row">
            <small>目標會員</small>
            <b>{{ currentCampaign.targetAudience }}</b>
          </div>
          <div v-if="currentCampaign.createdBy?.fullName" class="info__row">
            <small>建立者</small>
            <b>{{ currentCampaign.createdBy.fullName }}</b>
          </div>
          <div v-if="currentCampaign.description" class="info__desc">
            <small>說明</small>
            <b>{{ currentCampaign.description }}</b>
          </div>
        </div>
      </section>
    </div>

    <EmptyState
      v-else
      title="找不到活動"
      description="此活動不存在或已被刪除"
      icon="alert-circle"
      action-label="返回列表"
      action-to="/marketing/campaigns"
    />
  </div>
</template>

<style scoped>
.sub-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.ink,
.kpi {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-height: 224px;
}

.ink .display-number,
.kpi .display-number {
  font-size: clamp(56px, 6vw, 84px);
}

.ink__num {
  margin-top: 14px;
}

.ink__foot {
  display: flex;
  gap: 36px;
  padding-top: 16px;
  margin-top: 20px;
  border-top: 1px solid rgba(255, 255, 255, 0.12);
}

.ink__foot div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ink__foot strong {
  font-size: 18px;
  font-weight: 600;
}

.kpi__cap {
  font-size: var(--fs-footnote);
  color: var(--color-text-secondary);
}

.kpi__remain {
  color: var(--color-accent);
}

.prog {
  position: relative;
  height: 10px;
  margin: 34px 0 6px;
  border-radius: 99px;
  background: var(--color-bg-tertiary);
}

.prog__fill {
  position: absolute;
  inset: 0 auto 0 0;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--color-accent), #5ac8fa);
  transform-origin: left;
  animation: grow 800ms var(--ease-out) both 0.25s;
}

.prog__now {
  position: absolute;
  top: -9px;
  display: flex;
  flex-direction: column;
  align-items: center;
  transform: translateX(-50%);
}

.prog__now b {
  padding: 2px 10px;
  border-radius: 99px;
  font-size: 12px;
  background: var(--color-text-primary);
  color: var(--color-bg-primary);
}

.prog__now i {
  width: 2px;
  height: 8px;
  margin-top: 1px;
  background: var(--color-text-primary);
}

.prog__dates {
  display: flex;
  justify-content: space-between;
  margin-top: 20px;
  font-size: var(--fs-footnote);
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.prog__dates b {
  display: block;
  font-size: var(--fs-body);
  font-weight: 600;
  color: var(--color-text-primary);
}

.prog__end {
  text-align: right;
}

.res {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0 32px;
}

.res div {
  padding: 14px 0;
  border-top: 1px solid var(--color-divider);
}

.res small,
.info__row small,
.info__desc small {
  display: block;
  margin-bottom: 3px;
  font-size: var(--fs-caption);
  color: var(--color-text-secondary);
}

.res b {
  font-size: var(--fs-title-3);
  font-weight: 600;
}

.info {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0 32px;
}

.info__row {
  padding: 14px 0;
  border-top: 1px solid var(--color-divider);
}

.info__row b {
  font-weight: 600;
}

.info__desc {
  grid-column: 1 / -1;
  padding: 16px 0 2px;
  border-top: 1px solid var(--color-divider);
}

.info__desc b {
  font-weight: 500;
}

.edit-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-lg);
}

.edit-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-lg);
}

.edit-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-md);
}

@media (max-width: 768px) {
  .info,
  .res,
  .edit-row {
    grid-template-columns: minmax(0, 1fr);
  }

  .bento > * {
    grid-column: 1 / -1;
  }
}
</style>
