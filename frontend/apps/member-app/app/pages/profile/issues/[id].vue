<script setup lang="ts">
/**
 * Issue Detail Page
 * View issue details and resolution
 */
import type { Issue, IssueStatusLog } from '../../../composables/useIssues'

definePageMeta({
  middleware: 'auth',
})

const route = useRoute()
const router = useRouter()
const toast = useToast()
const { getIssue, getTypeLabel, getTypeSvg, getTypeTile, getStatusLabel, formatDate, canEdit, updateIssue } = useIssues()

const issueId = computed(() => route.params.id as string)
const issue = ref<Issue | null>(null)
const isLoading = ref(true)
const isEditing = ref(false)
const isSaving = ref(false)

// Edit form
const editForm = reactive({
  title: '',
  content: '',
})

// Load issue
const loadIssue = async () => {
  isLoading.value = true
  try {
    const next = await getIssue(issueId.value)
    // A failed reload keeps the issue on screen
    if (next) {
      issue.value = next
    } else if (!issue.value) {
      toast.error('找不到此問題')
      router.replace('/profile/issues')
    }
  } finally {
    isLoading.value = false
  }
}

// Start editing
const startEdit = () => {
  if (!issue.value || !canEdit(issue.value)) return
  editForm.title = issue.value.title
  editForm.content = issue.value.content
  isEditing.value = true
}

// Cancel editing
const cancelEdit = () => {
  isEditing.value = false
}

// Save edit
const saveEdit = async () => {
  if (!issue.value || isSaving.value) return

  if (!editForm.title.trim()) {
    toast.error('請輸入標題')
    return
  }

  if (editForm.content.trim().length < 10) {
    toast.error('請詳細描述問題（至少 10 字）')
    return
  }

  isSaving.value = true
  try {
    const result = await updateIssue(issue.value.id, {
      title: editForm.title.trim(),
      content: editForm.content.trim(),
    })

    if (result.success) {
      toast.success('已更新')
      isEditing.value = false
      if (result.data) {
        issue.value = { ...issue.value, ...result.data }
      } else {
        void loadIssue()
      }
    } else {
      toast.error(result.message)
    }
  } finally {
    isSaving.value = false
  }
}

// Status timeline (contract §4); falls back to what the issue itself knows
const timeline = computed<IssueStatusLog[]>(() => {
  const i = issue.value
  if (!i) return []
  if (i.statusHistory?.length) return i.statusHistory
  const rows: IssueStatusLog[] = [
    { id: 'submitted', fromStatus: null, toStatus: 'SUBMITTED', note: null, handler: null, createdAt: i.created_at },
  ]
  if (i.status !== 'SUBMITTED') {
    rows.push({
      id: 'current',
      fromStatus: 'SUBMITTED',
      toStatus: i.status,
      note: null,
      handler: i.assigned_to_name ? { id: i.assigned_to ?? '', name: i.assigned_to_name } : null,
      createdAt: i.resolved_at ?? i.updated_at,
    })
  }
  return rows
})

onMounted(() => {
  loadIssue()
})
</script>

<template>
  <main class="page--mobile">
    <div class="nav-row">
      <NuxtLink to="/profile/issues" class="nav-btn" aria-label="返回">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>
      </NuxtLink>
      <button v-if="issue && canEdit(issue) && !isEditing" class="nav-btn nav-btn--accent" aria-label="編輯" @click="startEdit">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>
      </button>
    </div>
    <h1 class="large-title">問題詳情</h1>
    <p class="lede">即時掌握處理進度</p>

    <div v-if="isLoading && !issue" class="stack">
      <div class="skeleton" style="height: 150px" />
      <div class="skeleton" style="height: 120px" />
    </div>

    <template v-else-if="issue">
      <section class="card card--hero rise">
        <div class="ih">
          <div class="ih__top">
            <span class="tile" :style="{ background: `var(--pastel-${getTypeTile(issue.type)})`, color: `var(--pastel-${getTypeTile(issue.type)}-ink)` }">
              <!-- eslint-disable-next-line vue/no-v-html -- static trusted icon markup -->
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="getTypeSvg(issue.type)" />
            </span>
            <IssueStatusBadge :status="issue.status" large />
          </div>
          <h2 class="ih__title">{{ issue.title }}</h2>
          <div class="ih__meta">
            <span class="badge badge-accent">{{ getTypeLabel(issue.type) }}</span>
            <span>提交於 {{ formatDate(issue.created_at) }}</span>
          </div>
        </div>
      </section>

      <template v-if="!isEditing">
        <section class="sec">
          <div class="sec-head"><h2>詳細說明</h2></div>
          <div class="card card-pad rise" style="--i: 1"><p class="ct">{{ issue.content }}</p></div>
        </section>

        <section class="sec">
          <div class="sec-head"><h2>處理進度</h2></div>
          <div class="card card-pad rise" style="--i: 2">
            <ol class="tl">
              <li v-for="(log, idx) in timeline" :key="log.id" class="tl__item" :class="{ 'tl__item--now': idx === timeline.length - 1 }">
                <span class="tl__dot">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>
                </span>
                <div class="tl__body">
                  <div class="tl__head">
                    <span class="tl__t">{{ getStatusLabel(log.toStatus) }}</span>
                    <span class="tl__d">{{ formatDate(log.createdAt) }}</span>
                  </div>
                  <div v-if="log.handler" class="tl__who">
                    <span class="avatar avatar--lavender">{{ log.handler.name.slice(0, 1) }}</span>
                    <div>
                      <div class="list-row__title">{{ log.handler.name }}</div>
                      <div class="footnote">處理人員</div>
                    </div>
                  </div>
                  <p v-if="log.note" class="tl__note">{{ log.note }}</p>
                  <div v-if="issue.resolution && idx === timeline.length - 1 && (log.toStatus === 'RESOLVED' || log.toStatus === 'CLOSED')" class="tl__bubble">
                    <b>處理結果</b>{{ issue.resolution }}
                  </div>
                </div>
              </li>
            </ol>
          </div>
        </section>

        <div v-if="!canEdit(issue) && !issue.resolution" class="alert alert--info" style="margin-top: 20px">
          問題處理中，無法修改內容
        </div>
      </template>

      <form v-else class="card card-pad rise edit-form" @submit.prevent="saveEdit">
        <div class="field">
          <label for="edit-title" class="field__label">標題</label>
          <input id="edit-title" v-model="editForm.title" type="text" class="input" maxlength="100">
        </div>
        <div class="field">
          <label for="edit-content" class="field__label">詳細說明</label>
          <textarea id="edit-content" v-model="editForm.content" class="textarea" rows="6" maxlength="2000" />
        </div>
        <div class="edit-actions">
          <button type="button" class="btn btn-secondary" :disabled="isSaving" @click="cancelEdit">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="isSaving">
            <span v-if="!isSaving">儲存</span>
            <span v-else class="spin" />
          </button>
        </div>
      </form>
    </template>
  </main>
</template>

<style scoped>
.nav-row { display: flex; align-items: center; justify-content: space-between; height: 60px; }
.nav-btn { width: 44px; height: 44px; border-radius: 50%; border: 0; display: grid; place-items: center; background: var(--color-bg-primary); color: var(--color-text-primary); box-shadow: var(--shadow-sm); text-decoration: none; cursor: pointer; }
.nav-btn--accent { background: linear-gradient(180deg, #0071e3, #0068d6); color: #fff; box-shadow: var(--shadow-accent); }
.page--mobile > .large-title { margin: 0; }
.lede { margin: 4px 0 20px; color: var(--color-text-secondary); font-size: var(--fs-body); }
.stack { display: flex; flex-direction: column; gap: var(--card-gap); }
.sec { margin-top: 28px; }
.sec-head { margin: 0 4px 8px; }
.sec-head h2 { font-size: var(--fs-title-2); font-weight: 600; }
.tile { width: 40px; height: 40px; border-radius: 13px; display: grid; place-items: center; flex-shrink: 0; }
.ih { display: flex; flex-direction: column; gap: 14px; }
.ih__top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.ih__title { font-size: 22px; font-weight: 700; line-height: 1.3; overflow-wrap: anywhere; }
.ih__meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.ct { font-size: 15px; line-height: 1.7; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--color-text-primary); }
.tl { display: flex; flex-direction: column; margin: 4px 0 0; padding: 0; list-style: none; }
.tl__item { display: flex; gap: 14px; position: relative; padding-bottom: 22px; }
.tl__item:last-child { padding-bottom: 0; }
.tl__item::before { content: ''; position: absolute; left: 11px; top: 26px; bottom: -2px; width: 2px; border-radius: 1px; background: var(--color-success); }
.tl__item:last-child::before { display: none; }
.tl__dot { width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; background: var(--color-success); color: #fff; flex-shrink: 0; margin-top: 1px; }
.tl__item--now .tl__dot { box-shadow: 0 0 0 5px var(--color-success-light); }
.tl__head { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
.tl__t { font-size: var(--fs-body); font-weight: 600; }
.tl__d { font-size: var(--fs-footnote); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.tl__body { flex: 1; min-width: 0; }
.tl__who { display: flex; align-items: center; gap: 10px; margin-top: 8px; }
.tl__who .avatar { width: 32px; height: 32px; font-size: 13px; }
.tl__note { margin: 8px 0 0; font-size: var(--fs-callout); color: var(--color-text-secondary); white-space: pre-wrap; }
.tl__bubble { margin-top: 10px; padding: 14px 16px; border-radius: var(--radius-lg); background: var(--color-success-light); font-size: var(--fs-callout); line-height: 1.65; white-space: pre-wrap; }
.tl__bubble b { display: block; font-size: var(--fs-footnote); color: var(--color-success-ink); margin-bottom: 4px; }
.edit-form { display: flex; flex-direction: column; gap: 20px; margin-top: 28px; }
.edit-form :is(.input, .textarea) { min-width: 0; font-size: 16px; }
.edit-actions { display: flex; gap: 10px; }
.edit-actions .btn { flex: 1; }
</style>
