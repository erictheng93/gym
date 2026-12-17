<script lang="ts">
import { ISSUE_TYPES } from '../../../schemas/issue.schema'
import type { IssueType } from '../../../schemas/issue.schema'

// Issue types for selection
const issueTypes = Object.entries(ISSUE_TYPES).map(([value, label]) => ({
  value: value as IssueType,
  label,
}))
</script>

<script setup lang="ts">
/**
 * New Issue Page
 * Submit a new issue report
 */
import { createIssueSchema } from '../../../schemas/issue.schema'

definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const toast = useToast()
const { createIssue, getTypeSvg, getTypeTile } = useIssues()

// Form state
const form = reactive({
  type: '' as IssueType | '',
  title: '',
  content: '',
})
const isSubmitting = ref(false)
const errors = reactive<Record<string, string>>({})

// Validation
const validateForm = () => {
  // Clear errors
  Object.keys(errors).forEach(key => delete errors[key])

  const result = createIssueSchema.safeParse({
    type: form.type || undefined,
    title: form.title,
    content: form.content,
  })

  if (!result.success) {
    for (const issue of result.error.issues) {
      const field = String(issue.path[0])
      errors[field] = issue.message
    }
    return false
  }

  return true
}

// Submit handler
const handleSubmit = async () => {
  if (!validateForm()) {
    const firstError = Object.values(errors)[0]
    toast.error(firstError || '請檢查輸入')
    return
  }

  isSubmitting.value = true

  try {
    const result = await createIssue({
      type: form.type as IssueType,
      title: form.title,
      content: form.content,
    })

    if (result.success) {
      toast.success('問題已提交')
      router.replace('/profile/issues')
    } else {
      toast.error(result.message)
    }
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <main class="page--mobile">
    <div class="nav-row">
      <NuxtLink to="/profile/issues" class="nav-btn" aria-label="返回">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>
      </NuxtLink>
    </div>
    <h1 class="large-title">提交問題</h1>
    <p class="lede">描述得越清楚，處理得越快</p>

    <form class="card card--flush rise" @submit.prevent="handleSubmit">
      <div class="form-section">
        <h2 class="form-section__title">問題類型</h2>
        <p class="form-section__desc">選擇最符合的分類</p>
        <div class="type-grid" role="group" aria-label="問題類型">
          <button
            v-for="issueType in issueTypes"
            :key="issueType.value"
            type="button"
            class="type-btn"
            :aria-pressed="form.type === issueType.value"
            @click="form.type = issueType.value"
          >
            <span class="tile" :style="{ background: `var(--pastel-${getTypeTile(issueType.value)})`, color: `var(--pastel-${getTypeTile(issueType.value)}-ink)` }">
              <!-- eslint-disable-next-line vue/no-v-html -- static trusted icon markup -->
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="getTypeSvg(issueType.value)" />
            </span>
            {{ issueType.label }}
          </button>
        </div>
        <p v-if="errors.type" class="field__error">{{ errors.type }}</p>
      </div>

      <div class="form-section">
        <h2 class="form-section__title">問題內容</h2>
        <p class="form-section__desc">標題簡短扼要，說明請附上時間與地點</p>
        <div class="fields">
          <div class="field">
            <label for="title" class="field__label">標題</label>
            <input id="title" v-model="form.title" type="text" class="input" placeholder="簡短描述您的問題" maxlength="100">
            <span v-if="errors.title" class="field__error">{{ errors.title }}</span>
            <span class="field__count">{{ form.title.length }}/100</span>
          </div>
          <div class="field">
            <label for="content" class="field__label">詳細說明</label>
            <textarea id="content" v-model="form.content" class="textarea" placeholder="請詳細描述您遇到的問題、發生時間地點等資訊" rows="6" maxlength="2000" />
            <span v-if="errors.content" class="field__error">{{ errors.content }}</span>
            <span class="field__count">{{ form.content.length }}/2000</span>
          </div>
        </div>
      </div>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary btn-large" :disabled="isSubmitting">
          <span v-if="!isSubmitting">提交問題</span>
          <span v-else class="spin" />
        </button>
      </div>
    </form>
  </main>
</template>

<style scoped>
.nav-row { display: flex; align-items: center; justify-content: space-between; height: 60px; }
.nav-btn { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: var(--color-bg-primary); color: var(--color-text-primary); box-shadow: var(--shadow-sm); text-decoration: none; }
.page--mobile > .large-title { margin: 0; }
.lede { margin: 4px 0 20px; color: var(--color-text-secondary); font-size: var(--fs-body); }
.fields { display: flex; flex-direction: column; gap: 20px; }
.field :is(.input, .textarea) { min-width: 0; font-size: 16px; }
.field__count { align-self: flex-end; font-size: var(--fs-caption); color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.type-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.type-btn { min-height: 84px; padding: 14px; border: 0; border-radius: var(--radius-lg); background: var(--color-bg-tertiary); color: var(--color-text-primary); font: 500 var(--fs-callout) / 1.2 var(--font-body); display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 8px; cursor: pointer; text-align: left; }
.type-btn[aria-pressed='true'] { background: var(--color-accent-light); color: var(--color-accent-ink); box-shadow: inset 0 0 0 1.5px var(--color-accent); font-weight: 600; }
.tile { width: 36px; height: 36px; border-radius: 11px; display: grid; place-items: center; }
.type-btn[aria-pressed='true'] .tile { background: var(--color-accent-fill) !important; color: #fff !important; }
.form-actions .btn { flex: 1; }
@media (min-width: 1024px) {
  .form-actions { bottom: 0; } /* no tab bar on desktop */
}
</style>
