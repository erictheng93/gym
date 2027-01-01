<script setup lang="ts">
/**
 * 職位管理頁面
 *
 * 管理職位與權限設定
 */
import { MESSAGES } from '~/constants'
import { useHrAccess } from '~/composables/hr/useHrAccess'
import type { ApiJobTitle } from '~/composables/useJobTitles'
import { PERMISSION_MODULES } from '~/constants/permissions'

definePageMeta({
  middleware: 'auth'
})

const router = useRouter()
const { canManageTitles } = useHrAccess()
const { jobTitles, isLoading, fetchJobTitles, deleteJobTitle } = useJobTitles()

// Modal state
const showDeleteModal = ref(false)
const selectedJobTitle = ref<ApiJobTitle | null>(null)
const deletingIds = ref(new Set<string>())
const isDeleting = computed(() => !!selectedJobTitle.value && deletingIds.value.has(selectedJobTitle.value.id))

// Load job titles
onMounted(async () => {
  await fetchJobTitles()
})

// Handle edit
const handleEdit = (jobTitle: ApiJobTitle) => {
  router.push(`/hr/job-titles/${jobTitle.id}/edit`)
}

// Handle delete confirm
const confirmDelete = (jobTitle: ApiJobTitle) => {
  selectedJobTitle.value = jobTitle
  showDeleteModal.value = true
}

// Handle delete
const handleDelete = async () => {
  const id = selectedJobTitle.value?.id
  if (!id || deletingIds.value.has(id)) return

  deletingIds.value.add(id)
  try {
    // deleteJobTitle toasts the backend's reason (e.g. 403 for non-admins) and returns false
    if (!(await deleteJobTitle(id))) return
    useToast().success(MESSAGES.SUCCESS.JOB_TITLE_DELETED)
    if (selectedJobTitle.value?.id === id) {
      showDeleteModal.value = false
      selectedJobTitle.value = null
    }
  } finally {
    deletingIds.value.delete(id)
  }
}

// 系統權限總數（由 PERMISSION_MODULES 推算）
const totalPermissions = PERMISSION_MODULES.reduce((n, m) => n + m.actions.length, 0)
const tones = ['sky', 'lavender', 'peach', 'mint'] as const

// Get permission count
const getPermissionCount = (jobTitle: ApiJobTitle) => {
  if (!jobTitle.permissionsConfig || typeof jobTitle.permissionsConfig !== 'object') {
    return 0
  }
  let count = 0
  const permissions = jobTitle.permissionsConfig as Record<string, unknown>
  Object.values(permissions).forEach((module) => {
    if (module && typeof module === 'object') {
      Object.values(module).forEach(value => {
        if (value === true) count++
      })
    }
  })
  return count
}
</script>

<template>
  <PageContainer class="page">
    <!-- Header -->
    <PageHeader
      title="職位管理"
      description="管理職位與權限設定"
    >
      <template #actions>
        <NuxtLink v-if="canManageTitles" to="/hr/job-titles/new" class="btn btn-primary">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 12h14" /><path d="M12 5v14" />
          </svg>
          新增職位
        </NuxtLink>
      </template>
    </PageHeader>

    <!-- Content -->
    <div class="page-content">
      <!-- Loading State -->
      <div v-if="isLoading && jobTitles.length === 0" class="bento" aria-busy="true">
        <div v-for="n in 3" :key="n" class="card card-pad span-4 jt-skeleton">
          <div class="skeleton jt-skeleton__ic" />
          <div class="skeleton jt-skeleton__line" />
        </div>
      </div>

      <!-- Empty State -->
      <div v-else-if="jobTitles.length === 0" class="card empty-state">
        <div class="empty-state__art">
          <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
            <rect width="20" height="14" x="2" y="7" rx="2" ry="2" /><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" />
          </svg>
        </div>
        <h3 class="empty-state__title">尚無職位</h3>
        <p v-if="canManageTitles" class="empty-state__desc">建立您的第一個職位以開始管理員工權限</p>
        <NuxtLink v-if="canManageTitles" to="/hr/job-titles/new" class="btn btn-primary">
          新增職位
        </NuxtLink>
      </div>

      <!-- Job Titles Grid -->
      <div v-else class="bento" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
        <section
          v-for="(jobTitle, index) in jobTitles"
          :key="jobTitle.id"
          class="card card-pad jt span-4 rise"
          :style="{ '--i': index }"
        >
          <div class="jt__top">
            <span
              class="jt__ic"
              :style="{ background: `var(--pastel-${tones[index % tones.length]})`, color: `var(--pastel-${tones[index % tones.length]}-ink)` }"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" /><path d="m9 12 2 2 4-4" />
              </svg>
            </span>
            <div v-if="canManageTitles" class="jt__acts">
              <button
                class="icon-btn icon-btn--sm"
                title="編輯"
                aria-label="編輯"
                @click="handleEdit(jobTitle)"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /><path d="m15 5 4 4" />
                </svg>
              </button>
              <button
                class="icon-btn icon-btn--sm icon-btn--danger"
                title="刪除"
                aria-label="刪除"
                @click="confirmDelete(jobTitle)"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                </svg>
              </button>
            </div>
          </div>

          <div>
            <h3>{{ jobTitle.name }}</h3>
            <div class="jt__n">
              <b>{{ getPermissionCount(jobTitle) }}</b>
              <span>{{ ' ' }}個權限 / 共 {{ totalPermissions }} 項</span>
            </div>
          </div>
          <div class="progress">
            <span :style="{ width: `${Math.min(100, (getPermissionCount(jobTitle) / totalPermissions) * 100)}%` }" />
          </div>
        </section>
      </div>
    </div>

    <!-- Delete Confirmation Modal -->
    <Teleport to="body">
      <Transition name="modal">
        <div v-if="showDeleteModal" class="scrim del-wrap" @click.self="showDeleteModal = false">
          <div class="modal" role="dialog" aria-modal="true" aria-labelledby="delete-job-title-heading">
            <div class="del-head">
              <h3 id="delete-job-title-heading">刪除職位</h3>
              <button class="icon-btn icon-btn--sm" aria-label="關閉" @click="showDeleteModal = false">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="18" x2="6" y1="6" y2="18" /><line x1="6" x2="18" y1="6" y2="18" />
                </svg>
              </button>
            </div>

            <div class="warning-message">
              <span class="warning-message__ic">
                <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><path d="M12 9v4" /><path d="M12 17h.01" />
                </svg>
              </span>
              <p>確定要刪除職位 <strong>{{ selectedJobTitle?.name }}</strong> 嗎？此操作無法復原。</p>
            </div>

            <div class="del-foot">
              <button class="btn btn-tinted-gray" @click="showDeleteModal = false">
                取消
              </button>
              <button class="btn btn-danger" :disabled="isDeleting" @click="handleDelete">
                <svg v-if="isDeleting" class="btn-spinner" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 12a9 9 0 1 1-6.219-8.56" />
                </svg>
                {{ isDeleting ? '刪除中...' : '確認刪除' }}
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </PageContainer>
</template>

<style scoped>
.jt {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-height: 176px;
  transition: transform var(--duration-fast) var(--ease-out), box-shadow var(--duration-normal) var(--ease-out);
}

.jt:hover {
  box-shadow: var(--shadow-lg);
  transform: translateY(-1px);
}

.jt__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
}

.jt__ic {
  width: 44px;
  height: 44px;
  border-radius: 15px;
  display: grid;
  place-items: center;
}

.jt__acts {
  display: flex;
  gap: 2px;
  opacity: 0.55;
  transition: opacity var(--duration-fast);
}

.jt:hover .jt__acts,
.jt__acts:focus-within {
  opacity: 1;
}

.jt__acts .icon-btn {
  background: transparent;
}

.jt__acts .icon-btn:hover {
  background: var(--color-bg-tertiary);
}

.jt__acts .icon-btn--danger:hover {
  background: var(--color-error-light);
  color: var(--color-error-ink);
}

.jt h3 {
  font-size: 19px;
  font-weight: 600;
}

.jt__n {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 4px;
  font-variant-numeric: tabular-nums;
}

.jt__n b {
  font: 700 34px/1 var(--font-display);
  letter-spacing: -0.03em;
}

.jt__n span {
  font-size: 13px;
  color: var(--color-text-secondary);
}

.jt .progress {
  height: 5px;
  margin-top: auto;
}

.jt .progress > span {
  background: var(--color-accent-fill);
}

.jt-skeleton {
  min-height: 176px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.jt-skeleton__ic {
  width: 44px;
  height: 44px;
  border-radius: 15px;
}

.jt-skeleton__line {
  height: 40px;
  width: 60%;
}

.del-wrap {
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
}

.del-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.del-head h3 {
  font-size: var(--fs-title-3);
  font-weight: 600;
}

.warning-message {
  text-align: center;
  padding: var(--space-lg) 0;
}

.warning-message__ic {
  width: 56px;
  height: 56px;
  margin-bottom: var(--space-md);
  border-radius: 18px;
  display: inline-grid;
  place-items: center;
  background: var(--pastel-peach);
  color: var(--pastel-peach-ink);
}

.warning-message p {
  margin: 0;
  color: var(--color-text-secondary);
}

.warning-message strong {
  color: var(--color-text-primary);
}

.del-foot {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-sm);
}

.btn-spinner {
  animation: jt-spin 0.8s linear infinite;
}

@keyframes jt-spin {
  to { transform: rotate(360deg); }
}

@media (max-width: 768px) {
  .jt {
    grid-column: 1 / -1;
  }
}
</style>
