<script lang="ts">
const typeOptions = [
  { value: 'PROMOTION', label: '促銷活動' },
  { value: 'REFERRAL', label: '推薦活動' },
  { value: 'SEASONAL', label: '季節活動' },
  { value: 'MEMBERSHIP', label: '會籍活動' },
  { value: 'EVENT', label: '線下活動' },
  { value: 'OTHER', label: '其他' }
]

const segmentOptions = [
  { value: '', label: '全部會員' },
  { value: 'CHAMPIONS', label: '冠軍會員' },
  { value: 'LOYAL', label: '忠誠會員' },
  { value: 'AT_RISK', label: '風險會員' },
  { value: 'LOST', label: '流失會員' }
]
</script>

<script setup lang="ts">
import { formatCurrency } from '@gym-nexus/shared/utils'
/**
 * 新增行銷活動頁面
 */
import { MESSAGES } from '~/constants'
import { campaignSchema, type CampaignFormInput } from '~/schemas/campaign.schema'
import { useZodFormValidation } from '~/composables/core/useZodFormValidation'

definePageMeta({
  middleware: 'auth'
})

const toast = useToast()
const router = useRouter()
const { createCampaign } = useCampaigns()
const { branches, fetchBranches } = useBranches()

const initialData: CampaignFormInput = {
  name: '',
  description: '',
  campaignType: 'PROMOTION',
  startDate: '',
  endDate: '',
  budget: null
}

const {
  formData,
  errors,
  validateField,
  validate
} = useZodFormValidation(campaignSchema, initialData)

// Fields outside the validation schema
const additionalData = ref({
  isActive: true,
  targetAudience: '',
  branchId: ''
})

const isSubmitting = ref(false)

// Live preview card (derived from the form values only)
const DAY_MS = 86_400_000
const durationDays = computed(() => {
  const { startDate, endDate } = formData
  if (!startDate || !endDate) return null
  const days = (Date.parse(endDate) - Date.parse(startDate)) / DAY_MS + 1
  return Number.isFinite(days) && days > 0 ? Math.round(days) : null
})
const typeLabel = computed(() => typeOptions.find(o => o.value === formData.campaignType)?.label ?? '')
const segmentLabel = computed(() => segmentOptions.find(o => o.value === additionalData.value.targetAudience)?.label ?? '全部會員')
const branchLabel = computed(() => branches.value.find(b => b.id === additionalData.value.branchId)?.name ?? '全部分店')
const budgetLabel = computed(() => formData.budget ? formatCurrency(formData.budget) : '—')
const formatDay = (iso: string) => iso ? iso.replaceAll('-', '/') : '—'

onMounted(async () => {
  await fetchBranches()
})

const handleSubmit = async () => {
  if (isSubmitting.value) return
  if (!validate()) {
    toast.error(MESSAGES.COMMON.VALIDATION_ERROR)
    return
  }

  isSubmitting.value = true
  try {
    // createCampaign shows the backend's error itself and returns null on failure
    const result = await createCampaign({
      name: formData.name,
      campaignType: formData.campaignType,
      startDate: formData.startDate,
      endDate: formData.endDate,
      description: formData.description || undefined,
      budget: formData.budget ? Number(formData.budget) : undefined,
      targetAudience: additionalData.value.targetAudience || undefined,
      branchId: additionalData.value.branchId || undefined,
      isActive: additionalData.value.isActive
    })
    if (!result) return
    toast.success('活動建立成功')
    await navigateTo(`/marketing/campaigns/${result.id}`)
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <div class="page">
    <PageHeader
      title="新增行銷活動"
      description="建立新的行銷活動"
      back-to="/marketing/campaigns"
    />

    <div class="bento form-wrap">
      <form class="card card--flush span-8" @submit.prevent="handleSubmit">
        <section class="form-section">
          <h2 class="form-section__title">基本資訊</h2>
          <p class="form-section__desc">活動名稱會顯示在行銷活動列表與會員端。</p>
          <div class="form-grid">
            <FormInput
              v-model="formData.name"
              class="full"
              label="活動名稱"
              placeholder="例：2024 新年促銷"
              required
              :error="errors.name"
              @blur="validateField('name')"
            />

            <FormTextarea
              class="full"
              :model-value="formData.description ?? undefined"
              label="活動說明"
              placeholder="活動詳細說明..."
              :rows="3"
              :error="errors.description"
              @update:model-value="formData.description = $event ?? undefined"
              @blur="validateField('description')"
            />

            <FormSelect
              v-model="formData.campaignType"
              label="活動類型"
              :options="typeOptions"
              required
              :error="errors.campaignType"
              @blur="validateField('campaignType')"
            />

            <FormInput
              v-model="formData.budget"
              label="活動預算"
              type="number"
              placeholder="0"
              :error="errors.budget"
              @blur="validateField('budget')"
            >
              <template #prefix>NT$</template>
            </FormInput>

            <FormDatePicker
              v-model="formData.startDate"
              label="開始日期"
              required
              :error="errors.startDate"
              @blur="validateField('startDate')"
            />

            <FormDatePicker
              v-model="formData.endDate"
              label="結束日期"
              required
              :error="errors.endDate"
              @blur="validateField('endDate')"
            />
          </div>
        </section>

        <section class="form-section">
          <h2 class="form-section__title">目標設定</h2>
          <p class="form-section__desc">指定要觸及的會員分群與適用分店。</p>
          <div class="form-grid">
            <FormSelect
              v-model="additionalData.targetAudience"
              label="目標會員分群"
              :options="segmentOptions"
            />

            <div class="field">
              <label class="field__label" for="campaign-branch">適用分店</label>
              <select id="campaign-branch" v-model="additionalData.branchId" class="select">
                <option value="">全部分店</option>
                <option v-for="branch in branches" :key="branch.id" :value="branch.id">
                  {{ branch.name }}
                </option>
              </select>
            </div>

            <div class="full sw-row">
              <div>
                <b id="campaign-active-label">建立後立即啟用</b>
                <span>關閉時將以「已停用」狀態建立，之後可在詳情頁啟用。</span>
              </div>
              <button
                type="button"
                class="switch"
                role="switch"
                aria-labelledby="campaign-active-label"
                :aria-checked="additionalData.isActive"
                @click="additionalData.isActive = !additionalData.isActive"
              />
            </div>
          </div>
        </section>

        <div class="form-actions">
          <button type="button" class="btn btn-tinted-gray" @click="router.back()">
            取消
          </button>
          <button type="submit" class="btn btn-primary" :disabled="isSubmitting">
            {{ isSubmitting ? '建立中...' : '建立活動' }}
          </button>
        </div>
      </form>

      <aside class="span-4 side-sticky">
        <section class="card card-pad dur">
          <p class="eyebrow">活動預覽</p>
          <div class="dur__type"><span class="badge badge--dot badge-warning">{{ typeLabel }}</span></div>
          <div class="title-3 dur__name">{{ formData.name || '未命名活動' }}</div>
          <span v-if="durationDays" class="display-number">{{ durationDays }}<small>天</small></span>
          <span v-else class="footnote">選擇開始與結束日期後顯示活動天數</span>
          <div v-if="durationDays" class="dur__bar"><i /></div>
          <div class="dur__dates">
            <span>{{ formatDay(formData.startDate) }}</span>
            <span>{{ formatDay(formData.endDate) }}</span>
          </div>
          <div class="mini-meta">
            <div><span>預算</span><b>{{ budgetLabel }}</b></div>
            <div><span>目標會員</span><b>{{ segmentLabel }}</b></div>
            <div><span>適用分店</span><b>{{ branchLabel }}</b></div>
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.form-wrap {
  align-items: start;
}

.side-sticky {
  position: sticky;
  top: 24px;
}

.sw-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
  border-radius: var(--radius-lg);
  background: var(--color-bg-quaternary);
}

.sw-row b {
  display: block;
  font-weight: 600;
}

.sw-row span {
  font-size: var(--fs-footnote);
  color: var(--color-text-secondary);
}

.dur__type {
  margin: 14px 0 4px;
}

.dur__name {
  margin-bottom: 10px;
}

.dur .display-number {
  font-size: 72px;
}

.dur__bar {
  height: 8px;
  margin-top: 18px;
  overflow: hidden;
  border-radius: 99px;
  background: var(--color-bg-tertiary);
}

.dur__bar i {
  display: block;
  width: 100%;
  height: 100%;
  background: linear-gradient(90deg, var(--color-warning), #ffb84d);
  transform-origin: left;
  animation: grow 700ms var(--ease-out) both 0.2s;
}

.dur__dates {
  display: flex;
  justify-content: space-between;
  margin-top: 8px;
  font-size: var(--fs-caption);
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.mini-meta {
  display: grid;
  gap: 10px;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--color-divider);
  font-size: var(--fs-footnote);
  color: var(--color-text-secondary);
}

.mini-meta div {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

.mini-meta b {
  font-weight: 600;
  text-align: right;
  color: var(--color-text-primary);
}

@media (max-width: 1024px) {
  .form-wrap > * {
    grid-column: 1 / -1;
  }

  .side-sticky {
    position: static;
  }
}
</style>
