<template>
  <main class="page--mobile lessons">
    <header class="lt rise">
      <div>
        <h1>教案管理</h1>
        <p>建立與管理訓練教案</p>
      </div>
      <NuxtLink to="/lessons/new" class="fab" aria-label="新增教案">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14" /></svg>
      </NuxtLink>
    </header>

    <div class="segmented seg-lg rise" style="--i: 1">
      <button type="button" :aria-pressed="!showTemplates" @click="switchTab(false)">我的教案</button>
      <button type="button" :aria-pressed="showTemplates" @click="switchTab(true)">教案範本</button>
    </div>

    <div class="search rise" style="--i: 2">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z" /></svg>
      <input v-model="searchQuery" class="input" type="search" placeholder="搜尋教案標題..." aria-label="搜尋教案" @input="debouncedSearch" />
    </div>

    <div v-if="showTemplates && categories.length > 0" class="chips cat-chips">
      <button type="button" class="chip" :aria-pressed="selectedCategory === ''" @click="selectCategory('')">全部</button>
      <button
        v-for="cat in categories"
        :key="cat"
        type="button"
        class="chip"
        :aria-pressed="selectedCategory === cat"
        @click="selectCategory(cat)"
      >
        {{ cat }}
      </button>
    </div>

    <div v-if="activeLoading && !displayPlans.length" class="list pl skeleton-list">
      <div v-for="n in 3" :key="n" class="skeleton" style="height: 92px" />
    </div>

    <div v-else-if="activeError" class="empty-state" role="status">
      <p>{{ activeError }}</p>
      <button type="button" class="btn" @click="showTemplates ? loadTemplates() : loadPlans()">重新載入</button>
    </div>
    <div v-else-if="displayPlans.length === 0" class="empty-state">
      <div class="empty-state__art">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
      </div>
      <h3 class="empty-state__title">{{ showTemplates ? '沒有可用的範本' : '尚未建立教案' }}</h3>
      <p class="empty-state__desc">{{ showTemplates ? '查看其他分類或稍後再試' : '點擊右上角新增教案' }}</p>
    </div>

    <div v-else class="list pl rise" :class="{ 'is-refreshing': activeLoading }" :aria-busy="activeLoading" style="--i: 3">
      <div v-for="plan in displayPlans" :key="plan.id" class="list-row list-row--interactive">
        <button type="button" class="row-main" @click="goToPlan(plan.id)">
          <span class="ic" :class="getDifficultyIconClass(plan.difficulty)">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
          </span>
          <span class="list-row__main">
            <span class="t">{{ plan.title }}</span>
            <span class="m">
              <span v-if="plan.difficulty" class="badge" :class="getDifficultyClass(plan.difficulty)">{{ getDifficultyText(plan.difficulty) }}</span>
              <span v-if="plan.duration_minutes" class="num">{{ plan.duration_minutes }} 分鐘</span>
              <span v-if="plan.template_category">{{ plan.template_category }}</span>
            </span>
            <span v-if="plan.objectives?.length" class="o">{{ plan.objectives[0] }}</span>
          </span>
        </button>
        <button v-if="showTemplates" type="button" class="icon-btn act act--copy" title="複製此範本" :aria-label="copying.has(plan.id) ? '複製中…' : '複製此範本'" :disabled="copying.has(plan.id)" @click.stop="handleCopy(plan.id)">
          <span v-if="copying.has(plan.id)" class="spin" aria-hidden="true" />
          <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
        </button>
        <button v-else type="button" class="icon-btn act" title="刪除" aria-label="刪除教案" @click.stop="handleDelete(plan.id)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /></svg>
        </button>
      </div>
    </div>

    <button v-if="displayPlans.length > 0 && displayPlans.length < activeTotal" type="button" class="loadmore" :disabled="activeLoading" @click="loadMore">
      載入更多<span>{{ displayPlans.length }} / {{ activeTotal }}</span>
    </button>
  </main>
</template>

<script lang="ts">
const DIFFICULTY_ICON_CLASSES: Record<string, string> = {
  BEGINNER: 'tone-mint',
  INTERMEDIATE: 'tone-peach',
  ADVANCED: 'tone-rose',
}

const DIFFICULTY_CLASSES: Record<string, string> = {
  BEGINNER: 'badge-success',
  INTERMEDIATE: 'badge-warning',
  ADVANCED: 'badge-error',
}

const DIFFICULTY_TEXTS: Record<string, string> = {
  BEGINNER: '初階',
  INTERMEDIATE: '中階',
  ADVANCED: '進階',
}
</script>

<script setup lang="ts">
definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const { success, error: showError } = useToast()
const { plans, templates, categories, loading, templatesLoading, listError, templatesError, total, templatesTotal, fetchPlans, refillPlans, fetchTemplates, deletePlan, copyPlan } = useLessonPlans()

const showTemplates = ref(false)
const searchQuery = ref('')
const selectedCategory = ref('')
const offset = ref(0)
const limit = 20
const copying = ref(new Set<string>())
// Rows being deleted are only hidden, so a refusal puts them back where they were.
const deleting = ref(new Set<string>())
const shownPlans = computed(() => plans.value.filter(plan => !deleting.value.has(plan.id)))

const displayPlans = computed(() => showTemplates.value ? templates.value : shownPlans.value)
const activeLoading = computed(() => showTemplates.value ? templatesLoading.value : loading.value)
const activeError = computed(() => showTemplates.value ? templatesError.value : listError.value)
const activeTotal = computed(() => showTemplates.value ? templatesTotal.value : total.value - (plans.value.length - shownPlans.value.length))

const switchTab = (isTemplates: boolean) => {
  showTemplates.value = isTemplates
  offset.value = 0
  if (isTemplates) {
    loadTemplates()
  } else {
    loadPlans()
  }
}

const selectCategory = (cat: string) => {
  selectedCategory.value = cat
  offset.value = 0
  loadTemplates()
}

let searchTimeout: ReturnType<typeof setTimeout>
const debouncedSearch = () => {
  clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    offset.value = 0
    if (showTemplates.value) {
      loadTemplates()
    } else {
      loadPlans()
    }
  }, 300)
}

// The search the rows belong to; the box may already hold newer text.
let loadedSearch: string | undefined
const loadPlans = async () => {
  loadedSearch = searchQuery.value || undefined
  await fetchPlans({
    is_template: false,
    search: loadedSearch,
    limit,
    offset: offset.value,
  })
}

const loadTemplates = async () => {
  await fetchTemplates({
    category: selectedCategory.value || undefined,
    limit,
    offset: offset.value,
  })
}

const loadMore = async () => {
  if (activeLoading.value) return
  offset.value += limit
  if (showTemplates.value) {
    await loadTemplates()
  } else {
    await loadPlans()
  }
}

const goToPlan = (id: string) => {
  router.push(`/lessons/${id}`)
}

const getDifficultyIconClass = (difficulty: string | null | undefined) => {
  return DIFFICULTY_ICON_CLASSES[difficulty || ''] || 'tone-sky'
}

const getDifficultyClass = (difficulty: string) => {
  return DIFFICULTY_CLASSES[difficulty] || ''
}

const getDifficultyText = (difficulty: string) => {
  return DIFFICULTY_TEXTS[difficulty] || difficulty
}

const handleCopy = async (id: string) => {
  if (copying.value.has(id)) return
  copying.value.add(id)
  try {
    const result = await copyPlan(id)
    if (result.success) {
      success('教案已複製')
      showTemplates.value = false
      offset.value = 0
      await loadPlans()
    } else {
      showError(result.message || '複製失敗')
    }
  } finally {
    copying.value.delete(id)
  }
}

const handleDelete = async (id: string) => {
  if (deleting.value.has(id)) return
  if (!confirm('確定要刪除此教案嗎？')) return

  deleting.value.add(id)
  try {
    const result = await deletePlan(id)
    if (!result.success) return showError(result.message || '刪除失敗')
    success('教案已刪除')
    const left = plans.value.filter(plan => plan.id !== id)
    if (left.length === plans.value.length) return
    plans.value = left
    total.value--
    const missing = Math.min(offset.value + limit, total.value) - left.length
    if (missing > 0) void refillPlans({ is_template: false, search: loadedSearch, limit: missing, offset: left.length })
  } finally {
    deleting.value.delete(id)
  }
}

onMounted(() => {
  loadPlans()
})

onBeforeUnmount(() => {
  clearTimeout(searchTimeout)
})
</script>

<style scoped>
.lt { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 12px 0 18px; }
.lt h1 { font-size: 34px; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; color: var(--color-text-primary); }
.lt p { margin-top: 4px; font-size: 15px; color: var(--color-text-secondary); }
.fab { width: 48px; height: 48px; flex-shrink: 0; border-radius: 50%; display: grid; place-items: center; color: #fff; background: linear-gradient(180deg, #0071e3, #0068d6); box-shadow: var(--shadow-accent), inset 0 1px 0 rgba(255, 255, 255, 0.18); text-decoration: none; }
.seg-lg { display: flex; width: 100%; margin-bottom: 12px; }
.seg-lg button { flex: 1; height: 44px; font-size: 14px; }
.search .input { height: 48px; font-size: 16px; }
.search svg { left: 16px; }
.chips.cat-chips { margin: 12px -20px 0; padding: 2px 20px 6px; gap: 6px; }
.cat-chips .chip { height: 44px; padding: 0 15px; font-size: 14px; flex-shrink: 0; }
.pl { margin-top: 16px; }
.skeleton-list { display: grid; gap: 1px; }
.pl .list-row { min-height: 92px; padding: 14px 8px 14px 16px; --divider-inset: 84px; gap: 8px; }
.row-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 14px; padding: 0; border: 0; background: none; text-align: left; font: inherit; color: inherit; cursor: pointer; }
.ic { width: 52px; height: 52px; border-radius: 16px; flex-shrink: 0; display: grid; place-items: center; }
.t { display: block; font-size: 16px; font-weight: 600; line-height: 1.3; color: var(--color-text-primary); }
.m { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 4px; font-size: 13px; color: var(--color-text-secondary); }
.m .badge { height: 20px; font-size: 11px; padding: 0 8px; }
.o { display: block; margin-top: 4px; font-size: 13px; color: var(--color-text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.act { width: 44px; height: 44px; flex-shrink: 0; background: var(--color-error-light); color: var(--color-error-ink); }
.act--copy { background: var(--color-accent-light); color: var(--color-accent-ink); }

@media (min-width: 1024px) {
  .page--mobile.lessons { max-width: 1040px; }
  .lt { padding: 26px 0 20px; align-items: center; }
  .seg-lg { width: 360px; }
  .search { max-width: 480px; }
  .pl { background: none; box-shadow: none; overflow: visible; display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; }
  .pl .list-row { min-height: 108px; background: var(--color-bg-primary); border-radius: var(--radius-xl); box-shadow: var(--shadow-sm); }
  .pl .list-row::before { display: none; }
  .pl .list-row--interactive:hover { background: var(--color-bg-primary); box-shadow: var(--shadow-md); }
  .chips.cat-chips { margin: 12px 0 0; padding: 2px 0 6px; flex-wrap: wrap; }
}
/* desktop: the add button carries its label, an icon-only circle is a phone pattern */
@media (min-width: 1024px) {
  .fab { width: auto; height: 44px; padding: 0 18px 0 14px; border-radius: var(--radius-full); display: inline-flex; align-items: center; gap: 6px; font-size: 15px; font-weight: 600; }
  .fab::after { content: attr(aria-label); }
}
</style>
