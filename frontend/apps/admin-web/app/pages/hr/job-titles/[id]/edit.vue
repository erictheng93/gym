<script setup lang="ts">
/**
 * 編輯職位頁面
 *
 * 修改職位名稱與權限設定
 */
import { MESSAGES } from '~/constants'
import { PERMISSION_MODULES, createEmptyPermissions, createFullPermissions } from '~/constants/permissions'
import { HR_ADMIN_ROLES } from '~/composables/hr/useHrAccess'

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const router = useRouter()
const { getJobTitle, updateJobTitle } = useJobTitles()

const jobTitleId = computed(() => route.params.id as string)

// Backend: only super_admin / admin may send permissionsConfig
const { user } = useAuth()
const canEditPermissions = computed(() => HR_ADMIN_ROLES.includes(user.value?.role ?? ''))

// Form state
const isLoading = ref(true)
const isSubmitting = ref(false)
const form = reactive({
  name: '',
  permissions_config: createEmptyPermissions()
})

// Form validation
const { errors, validate, clearErrors } = useFormValidation<typeof form>()

// Load job title data
const loadJobTitle = async () => {
  isLoading.value = true
  try {
    const jobTitle = await getJobTitle(jobTitleId.value)
    if (!jobTitle) {
      throw new Error('Job title not found')
    }
    form.name = jobTitle.name
    // the API sends camelCase `permissionsConfig`; overlay it on the full module list so every checkbox has a slot
    const saved = jobTitle.permissionsConfig ?? {}
    const merged = createEmptyPermissions()
    for (const [moduleKey, actions] of Object.entries(saved) as [string, unknown][]) {
      if (actions && typeof actions === 'object') {
        merged[moduleKey] = { ...merged[moduleKey], ...actions } as typeof merged[string]
      }
    }
    form.permissions_config = merged
  } catch (error) {
    console.error('Failed to load job title:', error)
    useToast().error(MESSAGES.ERRORS.JOB_TITLE_FETCH_FAILED)
    router.push('/hr/job-titles')
  } finally {
    isLoading.value = false
  }
}

const PERMISSION_MODULES_MAP = new Map(PERMISSION_MODULES.map(m => [m.key, m]))

// Permission helpers
const toggleModuleAll = (moduleKey: string, value: boolean) => {
  const module = PERMISSION_MODULES_MAP.get(moduleKey)
  const modulePerms = form.permissions_config[moduleKey]
  if (!module || !modulePerms) return

  module.actions.forEach(action => {
    modulePerms[action.key] = value
  })
}

const isModuleFullyEnabled = (moduleKey: string) => {
  const module = PERMISSION_MODULES_MAP.get(moduleKey)
  const modulePerms = form.permissions_config[moduleKey]
  if (!module || !modulePerms) return false

  return module.actions.every(action =>
    modulePerms[action.key] === true
  )
}

const isModulePartiallyEnabled = (moduleKey: string) => {
  const module = PERMISSION_MODULES_MAP.get(moduleKey)
  const modulePerms = form.permissions_config[moduleKey]
  if (!module || !modulePerms) return false

  let enabledCount = 0
  for (const action of module.actions) {
    if (modulePerms[action.key] === true) {
      enabledCount++
    }
  }

  return enabledCount > 0 && enabledCount < module.actions.length
}

// Quick permission presets
const applyFullAccess = () => {
  form.permissions_config = createFullPermissions()
}

const applyReadOnly = () => {
  form.permissions_config = createEmptyPermissions()
  PERMISSION_MODULES.forEach(module => {
    const readAction = module.actions.find(a => a.key === 'read')
    const modulePerms = form.permissions_config[module.key]
    if (readAction && modulePerms) {
      modulePerms.read = true
    }
  })
}

const clearAllPermissions = () => {
  form.permissions_config = createEmptyPermissions()
}

// Form submission
const handleSubmit = async () => {
  clearErrors()

  const isValid = validate(form, {
    name: [required('請輸入職位名稱')]
  })

  if (!isValid) return

  isSubmitting.value = true
  try {
    // updateJobTitle toasts the backend's reason and returns null on failure
    const updated = await updateJobTitle(jobTitleId.value, {
      name: form.name.trim(),
      ...(canEditPermissions.value ? { permissionsConfig: form.permissions_config } : {})
    })
    if (!updated) return
    useToast().success(MESSAGES.SUCCESS.JOB_TITLE_UPDATED)
    router.push('/hr/job-titles')
  } finally {
    isSubmitting.value = false
  }
}

// Initial load
onMounted(() => {
  loadJobTitle()
})

// 權限矩陣：欄為共通動詞，缺少的動作以「—」佔位
const matrixActions = [
  { key: 'create', label: '新增' },
  { key: 'read', label: '檢視' },
  { key: 'update', label: '編輯' },
  { key: 'delete', label: '刪除' }
] as const

const totalPermissions = PERMISSION_MODULES.reduce((n, m) => n + m.actions.length, 0)

const findAction = (module: (typeof PERMISSION_MODULES)[number], key: string) =>
  module.actions.find(a => a.key === key)

const isChecked = (moduleKey: string, actionKey: string) =>
  form.permissions_config[moduleKey]?.[actionKey as 'read'] === true

const setChecked = (moduleKey: string, actionKey: string, value: boolean) => {
  const modulePerms = form.permissions_config[moduleKey]
  if (modulePerms) modulePerms[actionKey as 'read'] = value
}

const moduleCount = (module: (typeof PERMISSION_MODULES)[number]) =>
  module.actions.filter(a => isChecked(module.key, a.key)).length

const selectedCount = computed(() =>
  PERMISSION_MODULES.reduce((n, m) => n + moduleCount(m), 0)
)
</script>

<template>
  <div class="page fp">
    <!-- Loading State -->
    <template v-if="isLoading">
      <header class="page-header">
        <div>
          <h1 class="page-header__title">編輯職位</h1>
          <p class="page-header__subtitle">修改職位名稱與權限設定</p>
        </div>
      </header>
      <div class="card form-skeleton" aria-busy="true">
        <div class="skeleton" style="height: 44px" />
        <div class="skeleton" style="height: 44px" />
        <div class="skeleton" style="height: 240px" />
      </div>
    </template>

    <!-- Form Content -->
    <template v-else>
      <header class="page-header rise">
        <div>
          <button type="button" class="eyebrow back-link" @click="router.back()">
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="m15 18-6-6 6-6" />
            </svg>
            職位管理
          </button>
          <h1 class="page-header__title">編輯職位</h1>
          <p class="page-header__subtitle">修改職位名稱與權限設定</p>
        </div>
      </header>

      <form class="card card--flush rise" style="--i: 1" @submit.prevent="handleSubmit">
        <section class="form-section">
          <h2 class="form-section__title">基本資訊</h2>
          <p class="form-section__desc">職位名稱會顯示在員工資料中。</p>
          <div class="form-grid">
            <FormInput
              v-model="form.name"
              label="職位名稱"
              placeholder="例：店長、教練、櫃檯人員"
              :required="true"
              :error="errors.name"
            />
          </div>
        </section>

        <section class="form-section">
          <div class="ro">
            <div>
              <h2 class="form-section__title">權限設定</h2>
              <p class="form-section__desc ro__desc">依模組勾選可執行的動作，或使用快速套用。</p>
              <p v-if="!canEditPermissions" class="field__hint">僅管理員可調整權限</p>
            </div>
            <span class="sum">已選 <b>{{ selectedCount }}</b> / {{ totalPermissions }} 項</span>
          </div>

          <!-- Quick Presets -->
          <div class="chips presets">
            <button type="button" class="chip" :disabled="!canEditPermissions" @click="applyFullAccess">
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
              全部權限
            </button>
            <button type="button" class="chip" :disabled="!canEditPermissions" @click="applyReadOnly">
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" />
              </svg>
              僅檢視
            </button>
            <button type="button" class="chip" :disabled="!canEditPermissions" @click="clearAllPermissions">
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                <line x1="18" x2="6" y1="6" y2="18" /><line x1="6" x2="18" y1="6" y2="18" />
              </svg>
              清除全部
            </button>
          </div>

          <div class="matrix-wrap">
            <table class="matrix">
              <thead>
                <tr>
                  <th>模組</th>
                  <th class="all-col">全選</th>
                  <th v-for="col in matrixActions" :key="col.key">{{ col.label }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="module in PERMISSION_MODULES" :key="module.key">
                  <td>
                    <b class="mod-name">{{ module.label }}</b>
                    <span class="mod-desc">{{ module.description }}</span>
                  </td>
                  <td>
                    <label
                      class="ck"
                      :class="{ on: isModuleFullyEnabled(module.key), part: isModulePartiallyEnabled(module.key) }"
                    >
                      <input
                        type="checkbox"
                        :aria-label="`${module.label} 全選`"
                        :checked="isModuleFullyEnabled(module.key)"
                        :indeterminate="isModulePartiallyEnabled(module.key)"
                        :disabled="!canEditPermissions"
                        @change="toggleModuleAll(module.key, ($event.target as HTMLInputElement).checked)"
                      >
                      <svg v-if="isModulePartiallyEnabled(module.key)" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="5" x2="19" y1="12" y2="12" /></svg>
                      <svg v-else xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                    </label>
                    <span class="mbadge" :class="{ on: moduleCount(module) > 0 }">{{ moduleCount(module) }} / {{ module.actions.length }}</span>
                  </td>
                  <td v-for="col in matrixActions" :key="col.key">
                    <label
                      v-if="findAction(module, col.key)"
                      class="ck"
                      :class="{ on: isChecked(module.key, col.key) }"
                    >
                      <input
                        type="checkbox"
                        :aria-label="findAction(module, col.key)?.label"
                        data-testid="action-checkbox"
                        :disabled="!canEditPermissions"
                        :checked="isChecked(module.key, col.key)"
                        @change="setChecked(module.key, col.key, ($event.target as HTMLInputElement).checked)"
                      >
                      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                    </label>
                    <span v-else class="na" aria-hidden="true">—</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <div class="form-actions">
          <button type="button" class="btn btn-tinted-gray" @click="router.back()">
            取消
          </button>
          <button type="submit" class="btn btn-primary btn-large" :disabled="isSubmitting">
            <svg v-if="isSubmitting" class="btn-spinner" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
            </svg>
            {{ isSubmitting ? '更新中...' : '更新職位' }}
          </button>
        </div>
      </form>
    </template>
  </div>
</template>


<style scoped>
.fp {
  max-width: 960px;
  margin: 0 auto;
}

.back-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-accent);
  cursor: pointer;
  font-family: inherit;
}

.ro {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
}

.ro__desc {
  margin-bottom: 0;
}

.sum {
  margin-left: auto;
  font-size: 13px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.sum b {
  color: var(--color-text-primary);
  font-size: 15px;
}

.presets {
  margin: 18px 0 20px;
}

.form-skeleton {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
  padding: var(--space-lg);
}

.matrix-wrap {
  overflow-x: auto;
}

.matrix {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
}

.matrix th {
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
  text-align: center;
  background: var(--color-bg-quaternary);
}

.matrix th:first-child {
  text-align: left;
  border-radius: 12px 0 0 12px;
  padding-left: 16px;
}

.matrix th:last-child {
  border-radius: 0 12px 12px 0;
}

.matrix td {
  padding: 14px 12px;
  text-align: center;
  border-top: 1px solid var(--color-divider);
}

.matrix tbody tr:first-child td {
  border-top: 0;
}

.matrix td:first-child {
  text-align: left;
  padding-left: 16px;
}

.mod-name {
  display: block;
  font-size: 15px;
  font-weight: 600;
}

.mod-desc {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.all-col {
  width: 92px;
}

.ck {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 9px;
  background: var(--color-bg-tertiary);
  color: transparent;
  cursor: pointer;
  transition: background var(--duration-fast), transform var(--duration-fast) var(--ease-out);
}

.ck input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}

.ck:hover {
  background: var(--color-separator, var(--color-bg-tertiary));
}

.ck:active {
  transform: scale(0.92);
}

.ck:focus-within {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.ck.on {
  background: var(--color-accent);
  color: #fff;
}

.ck.part {
  background: var(--color-accent-light);
  color: var(--color-accent);
}

.na {
  color: var(--color-text-tertiary);
}

.mbadge {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.mbadge.on {
  color: var(--color-accent);
}
.btn-spinner {
  animation: jt-spin 0.8s linear infinite;
}

@keyframes jt-spin {
  to { transform: rotate(360deg); }
}
</style>
