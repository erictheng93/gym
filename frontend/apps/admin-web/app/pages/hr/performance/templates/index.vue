<script setup lang="ts">
/**
 * KPI 範本管理頁面
 */
import { usePerformance, useHrAccess } from '~/composables/hr'
import type { KPITemplate } from '~/composables/hr/usePerformance'
import { apiErrorMessage } from '~/utils/api-error'

definePageMeta({
  middleware: 'auth'
})

const { confirm } = useConfirm()
const toast = useToast()
const { canViewHr, canManagePayroll } = useHrAccess()

const {
  kpiTemplates,
  isLoading,
  fetchKPITemplates,
  createKPITemplate,
  deleteKPITemplate
} = usePerformance()

const showCreateModal = ref(false)
const newTemplate = ref({
  name: '',
  description: '',
  kpis: [
    { id: 'kpi_1', name: '', weight: 25, target: 0 }
  ]
})

onMounted(() => {
  if (canViewHr.value) fetchKPITemplates()
})

// Add KPI item
const addKPI = () => {
  const id = `kpi_${newTemplate.value.kpis.length + 1}`
  newTemplate.value.kpis.push({ id, name: '', weight: 0, target: 0 })
}

// Remove KPI item
const removeKPI = (index: number) => {
  if (newTemplate.value.kpis.length > 1) {
    newTemplate.value.kpis.splice(index, 1)
  }
}

// Calculate total weight
const totalWeight = computed(() => {
  return newTemplate.value.kpis.reduce((sum, kpi) => sum + (kpi.weight || 0), 0)
})

const isCreating = ref(false)
const deletingIds = ref(new Set<string>())

// Create template
const handleCreate = async () => {
  if (isCreating.value) return

  if (!newTemplate.value.name.trim()) {
    toast.warning('請輸入範本名稱')
    return
  }

  if (totalWeight.value !== 100) {
    toast.warning('KPI 權重總和必須為 100%')
    return
  }

  const hasEmptyKPI = newTemplate.value.kpis.some(kpi => !kpi.name.trim())
  if (hasEmptyKPI) {
    toast.warning('請填寫所有 KPI 名稱')
    return
  }

  isCreating.value = true
  try {
    const created = await createKPITemplate({
      name: newTemplate.value.name,
      description: newTemplate.value.description,
      kpis: newTemplate.value.kpis
    })
    kpiTemplates.value = [...kpiTemplates.value, {
      id: created.id,
      name: created.name,
      description: created.description ?? undefined,
      job_title_id: created.jobTitleId,
      review_type: created.reviewType as KPITemplate['review_type'],
      kpis: created.kpis,
      is_default: !!created.isDefault,
      is_active: created.isActive !== false,
      date_created: created.createdAt ?? ''
    }]
    toast.success('範本建立成功')
    showCreateModal.value = false
    resetForm()
  } catch (error) {
    toast.error(apiErrorMessage(error, '建立失敗'))
  } finally {
    isCreating.value = false
  }
}

// Reset form
const resetForm = () => {
  newTemplate.value = {
    name: '',
    description: '',
    kpis: [{ id: 'kpi_1', name: '', weight: 25, target: 0 }]
  }
}

const kpiPalette = ['var(--color-accent)', 'var(--color-success)', 'var(--color-warning)', 'var(--color-purple, #af52de)', 'var(--color-teal)', 'var(--color-error)']
const kpiColor = (i: number) => kpiPalette[i % kpiPalette.length]

// Delete template
const handleDelete = async (templateId: string) => {
  const confirmed = await confirm({
    title: '刪除範本',
    message: '確定要刪除此 KPI 範本嗎？此操作無法復原。',
    confirmText: '確定刪除',
    confirmVariant: 'danger'
  })

  if (!confirmed || deletingIds.value.has(templateId)) return

  deletingIds.value.add(templateId)
  try {
    await deleteKPITemplate(templateId)
    kpiTemplates.value = kpiTemplates.value.filter(t => t.id !== templateId)
    toast.success('範本已刪除')
  } catch (error) {
    toast.error(apiErrorMessage(error, '刪除失敗'))
  } finally {
    deletingIds.value.delete(templateId)
  }
}
</script>

<template>
  <PageContainer class="page">
    <PageHeader
      title="KPI 範本管理"
      description="建立與管理績效考核 KPI 範本"
      back-to="/hr/performance"
    >
      <template #actions>
        <button class="btn btn-primary" @click="showCreateModal = true">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 5v14" /><path d="M5 12h14" />
          </svg>
          新增範本
        </button>
      </template>
    </PageHeader>

    <EmptyState
      v-if="!canViewHr"
      title="無權限"
      description="績效考核僅限管理員與店長檢視"
      icon="alert-circle"
    />

    <LoadingState v-else-if="isLoading && !kpiTemplates.length" />

    <div v-else-if="kpiTemplates.length" class="bento">
      <section
        v-for="(template, ti) in kpiTemplates"
        :key="template.id"
        class="card card-pad span-4 rise"
        :style="{ '--i': ti }"
      >
        <div class="template-header">
          <h3 class="template-name">{{ template.name }}</h3>
          <button
            v-if="canManagePayroll"
            class="icon-btn icon-btn--sm icon-btn--danger"
            :aria-label="deletingIds.has(template.id) ? '處理中…' : `刪除範本 ${template.name}`"
            :disabled="deletingIds.has(template.id)"
            @click="handleDelete(template.id)"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
              <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
            </svg>
          </button>
        </div>

        <p v-if="template.description" class="template-desc">{{ template.description }}</p>

        <div class="weight-bar" aria-hidden="true">
          <span
            v-for="(kpi, i) in template.kpis"
            :key="kpi.id"
            :style="{ flex: Math.max(kpi.weight || 0, 0.5), background: kpiColor(i) }"
          />
        </div>

        <ul class="kpi-list">
          <li v-for="(kpi, i) in template.kpis" :key="kpi.id" class="kpi-item">
            <span class="kpi-dot" :style="{ background: kpiColor(i) }" />
            <span class="kpi-main">
              <span class="kpi-name">{{ kpi.name }}</span>
              <span v-if="kpi.target" class="kpi-target">目標 {{ kpi.target }}</span>
            </span>
            <span class="kpi-weight">{{ kpi.weight }}%</span>
          </li>
        </ul>
      </section>
    </div>

    <EmptyState
      v-else
      title="尚無 KPI 範本"
      description="點擊上方按鈕建立第一個範本"
      icon="file-text"
    />

    <!-- Create Modal -->
    <AppModal
      v-model="showCreateModal"
      title="新增 KPI 範本"
      max-width="lg"
    >
      <div class="modal-form">
        <FormInput
          v-model="newTemplate.name"
          label="範本名稱"
          placeholder="例：業務人員 KPI"
          required
        />

        <FormTextarea
          v-model="newTemplate.description"
          label="說明"
          placeholder="範本說明（選填）"
          :rows="2"
        />

        <div class="kpi-section">
          <div class="kpi-header">
            <span class="section-title">KPI 項目</span>
            <span :class="['badge', totalWeight === 100 ? 'badge-success badge--dot' : 'badge-warning']">
              權重總計: {{ totalWeight }}%
            </span>
          </div>

          <div class="kpi-form-row kpi-form-head" aria-hidden="true">
            <span>KPI 名稱</span><span>權重</span><span>目標值</span><span />
          </div>
          <div v-for="(kpi, index) in newTemplate.kpis" :key="kpi.id" class="kpi-form-row">
            <FormInput
              v-model="kpi.name"
              placeholder="KPI 名稱"
              class="kpi-name-input"
            />
            <FormInput
              v-model="kpi.weight"
              type="number"
              placeholder="權重"
              :min="0"
              :max="100"
              class="kpi-weight-input"
            >
              <template #suffix>%</template>
            </FormInput>
            <FormInput
              v-model="kpi.target"
              type="number"
              placeholder="目標值"
              :min="0"
              class="kpi-target-input"
            />
            <button
              type="button"
              class="icon-btn icon-btn--sm"
              aria-label="移除此 KPI"
              :disabled="newTemplate.kpis.length === 1"
              @click="removeKPI(index)"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M5 12h14" />
              </svg>
            </button>
          </div>

          <button type="button" class="btn btn-secondary btn-sm" @click="addKPI">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 5v14" /><path d="M5 12h14" />
            </svg>
            新增 KPI
          </button>
        </div>
      </div>

      <template #footer>
        <button class="btn btn-secondary" @click="showCreateModal = false">取消</button>
        <button class="btn btn-primary" :disabled="isCreating" @click="handleCreate">{{ isCreating ? '建立中…' : '建立範本' }}</button>
      </template>
    </AppModal>
  </PageContainer>
</template>

<style scoped>
.template-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; margin-bottom: 8px; }
.template-name { font-size: var(--fs-title-3); font-weight: 600; margin: 0; }
.template-desc { font-size: 14px; color: var(--color-text-secondary); margin: 0 0 var(--space-md); }

.icon-btn--danger { color: var(--color-error-ink); }
.icon-btn:disabled { opacity: 0.4; cursor: default; }
.weight-bar { display: flex; gap: 3px; height: 8px; margin-bottom: 8px; }
.weight-bar span { border-radius: 4px; }

.kpi-list { list-style: none; margin: 0; padding: 0; }
.kpi-item { display: flex; align-items: center; gap: 12px; padding: 12px 0; }
.kpi-item + .kpi-item { border-top: 1px solid var(--color-divider); }
.kpi-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.kpi-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.kpi-name { font-size: 14px; font-weight: 500; }
.kpi-target { font-size: 12px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.kpi-weight { font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; }

/* Modal Form */
.modal-form { display: flex; flex-direction: column; gap: var(--space-lg); }
.kpi-section { display: flex; flex-direction: column; gap: var(--space-md); }
.kpi-header { display: flex; justify-content: space-between; align-items: center; }
.section-title { font-size: 14px; font-weight: 600; }
.kpi-form-row {
  display: grid;
  grid-template-columns: 1fr 80px 80px 32px;
  gap: var(--space-sm);
  align-items: flex-start;
}
.kpi-form-head { font-size: 12px; font-weight: 500; color: var(--color-text-secondary); }
.btn-sm { padding: var(--space-sm) var(--space-md); font-size: 13px; }
</style>
