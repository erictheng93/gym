<script lang="ts">
import { PAGES, MESSAGES } from '~/constants'

const difficultyOptions = [
  { value: '', label: '全部' },
  { value: 'BEGINNER', label: PAGES.CLASSES.DIFFICULTY_BEGINNER },
  { value: 'INTERMEDIATE', label: PAGES.CLASSES.DIFFICULTY_INTERMEDIATE },
  { value: 'ADVANCED', label: PAGES.CLASSES.DIFFICULTY_ADVANCED }
]

</script>

<script setup lang="ts">
import PendingLessons from '~/components/classes/PendingLessons.vue'
/**
 * 課程管理頁面
 *
 * 課程定義列表。GET /api/classes 回傳完整清單（無分頁、無搜尋），
 * 搜尋、類別與難度篩選在前端進行。
 */
import { useStoreManager } from '~/composables/useStoreManager'
import { PAGINATION } from '~/constants'
import { categoryTone } from '~/components/classes/categoryTone'
import { getDifficultyBadge } from '@gym-nexus/shared'
import { useClasses, filterClasses, getCategoryLabel, CLASS_CATEGORIES, type ApiClass, type ClassCategoryCode, type DifficultyLevel } from '~/composables/useClasses'

const { isStoreManager } = useStoreManager()

definePageMeta({
  middleware: 'auth'
})

const { allClasses, isLoading, fetchClasses } = useClasses()
const { branches, fetchBranches } = useBranches()

// Filter state
const search = ref('')
const selectedBranch = ref('')
const selectedCategory = ref<ClassCategoryCode | ''>('')
const selectedDifficulty = ref<DifficultyLevel | ''>('')
const currentPage = ref(1)
const pageSize = PAGINATION.DEFAULT_PAGE_SIZE

const filtered = computed(() => filterClasses(allClasses.value, {
  search: search.value,
  category: selectedCategory.value,
  difficulty: selectedDifficulty.value
}))
const totalPages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const pageRows = computed(() => filtered.value.slice((currentPage.value - 1) * pageSize, currentPage.value * pageSize))

watch([search, selectedCategory, selectedDifficulty], () => {
  currentPage.value = 1
})

watch(selectedBranch, () => {
  currentPage.value = 1
  fetchClasses(selectedBranch.value || undefined)
})

onMounted(async () => {
  await Promise.all([
    fetchClasses(),
    fetchBranches()
  ])
})

// Category chips show how many classes each category holds (ignoring the category filter itself)
const categoryChips = computed(() => {
  const base = filterClasses(allClasses.value, { search: search.value, category: '', difficulty: selectedDifficulty.value })
  return [
    { value: '' as const, label: '全部', count: base.length },
    ...CLASS_CATEGORIES.map(code => ({
      value: code,
      label: getCategoryLabel(code),
      count: base.filter(c => c.category === code).length
    }))
  ]
})

const handleRowClick = (classItem: ApiClass) => {
  navigateTo(`/classes/${classItem.id}`)
}
</script>

<template>
  <div class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">課程</p>
        <h1 class="page-header__title">{{ PAGES.CLASSES.TITLE }}</h1>
        <p class="page-header__subtitle">{{ PAGES.CLASSES.DESCRIPTION }}</p>
      </div>
      <div class="page-header__actions">
        <NuxtLink to="/classes/bookings" class="btn btn-tinted-gray">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" />
          </svg>
          {{ PAGES.CLASS_BOOKINGS.TITLE }}
        </NuxtLink>
        <NuxtLink v-if="isStoreManager" to="/classes/new" class="btn btn-primary">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          {{ PAGES.CLASSES.ADD_CLASS }}
        </NuxtLink>
      </div>
    </header>

    <PendingLessons v-if="isStoreManager" />

    <section class="table-card rise" style="--i: 1">
      <div class="toolbar">
        <div class="toolbar__row">
          <div class="search">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" /></svg>
            <input v-model="search" type="text" class="input" :placeholder="PAGES.CLASSES.SEARCH_PLACEHOLDER" aria-label="搜尋課程">
          </div>
          <select v-model="selectedBranch" class="select" aria-label="分店">
            <option value="">{{ MESSAGES.COMMON.ALL_BRANCHES }}</option>
            <option v-for="branch in branches" :key="branch.id" :value="branch.id">
              {{ branch.name }}
            </option>
          </select>
          <span class="divider-v" />
          <span class="footnote">{{ PAGES.CLASSES.DIFFICULTY }}</span>
          <div class="segmented" role="group" :aria-label="PAGES.CLASSES.DIFFICULTY">
            <button
              v-for="opt in difficultyOptions"
              :key="opt.value"
              type="button"
              :aria-pressed="selectedDifficulty === opt.value"
              @click="selectedDifficulty = opt.value as DifficultyLevel | ''"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>
        <div class="chips" role="group" aria-label="課程類別">
          <button
            v-for="chip in categoryChips"
            :key="chip.value"
            type="button"
            class="chip"
            :aria-pressed="selectedCategory === chip.value"
            @click="selectedCategory = chip.value"
          >
            {{ chip.label }} <span class="chip__count">{{ chip.count }}</span>
          </button>
        </div>
      </div>

      <div v-if="isLoading && !allClasses.length" class="state-block" role="status">
        <div v-for="n in 5" :key="n" class="skeleton" style="height: 44px" />
      </div>
      <div v-else-if="pageRows.length === 0" class="empty-state">
        <h2 class="empty-state__title">{{ PAGES.CLASSES.NO_CLASSES }}</h2>
        <p class="empty-state__desc">{{ PAGES.CLASSES.NO_CLASSES_HINT }}</p>
        <NuxtLink v-if="isStoreManager" to="/classes/new" class="btn btn-primary">{{ PAGES.CLASSES.ADD_CLASS }}</NuxtLink>
      </div>
      <div v-else class="table-scroll" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
        <table class="table">
          <thead>
            <tr>
              <th>{{ PAGES.CLASSES.NAME }}</th>
              <th class="hide-mobile">{{ PAGES.CLASSES.CATEGORY }}</th>
              <th class="col-num">{{ PAGES.CLASSES.DURATION }}</th>
              <th class="col-num hide-mobile">{{ PAGES.CLASSES.MAX_CAPACITY }}</th>
              <th class="hide-mobile">{{ PAGES.CLASSES.DIFFICULTY }}</th>
              <th class="hide-mobile">{{ PAGES.CLASSES.BRANCH }}</th>
              <th><span class="sr-only">操作</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in pageRows" :key="row.id" class="clickable-row" @click="handleRowClick(row)">
              <td>
                <div class="cell">
                  <span class="thumb" :class="`cat--${categoryTone(row.category)}`" aria-hidden="true">{{ row.name.slice(0, 1) }}</span>
                  <span class="cell__main">
                    <span class="cell__title">{{ row.name }}</span>
                    <span v-if="row.instructor?.fullName" class="cell__sub">{{ row.instructor.fullName }}</span>
                  </span>
                </div>
              </td>
              <td class="hide-mobile">
                <span v-if="row.category" class="cat" :class="`cat--${categoryTone(row.category)}`">{{ getCategoryLabel(row.category) }}</span>
                <span v-else class="text-tertiary">—</span>
              </td>
              <td class="col-num">{{ row.durationMinutes }} {{ PAGES.CLASSES.DURATION_MINUTES }}</td>
              <td class="col-num hide-mobile">{{ row.maxCapacity }} 人</td>
              <td class="hide-mobile">
                <AppBadge
                  :label="getDifficultyBadge(row.difficultyLevel).label"
                  :variant="getDifficultyBadge(row.difficultyLevel).variant"
                />
              </td>
              <td class="text-secondary hide-mobile">{{ row.branch?.name || '—' }}</td>
              <td>
                <div class="row-actions">
                  <NuxtLink :to="`/classes/${row.id}`" class="act" title="查看詳情" aria-label="查看詳情" @click.stop>
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  </NuxtLink>
                  <NuxtLink v-if="isStoreManager" :to="`/classes/${row.id}/edit`" class="act" title="編輯" aria-label="編輯" @click.stop>
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                      <path d="m15 5 4 4" />
                    </svg>
                  </NuxtLink>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="table-footer">
        <span>共 <strong class="num">{{ filtered.length }}</strong> 筆符合條件</span>
        <span class="pager">
          <button type="button" class="btn btn-ghost btn-small" :disabled="currentPage <= 1" @click="currentPage--">{{ MESSAGES.ACTIONS.PREV_PAGE }}</button>
          <span class="num">第 {{ currentPage }} / {{ totalPages }} 頁</span>
          <button type="button" class="btn btn-secondary btn-small" :disabled="currentPage >= totalPages" @click="currentPage++">{{ MESSAGES.ACTIONS.NEXT_PAGE }}</button>
        </span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.cat { display: inline-flex; align-items: center; height: 24px; padding: 0 10px; border-radius: 99px; font-size: 12px; font-weight: 600; white-space: nowrap; }
.cat--lavender { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.cat--peach { background: var(--pastel-peach); color: var(--pastel-peach-ink); }
.cat--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.cat--sky { background: var(--pastel-sky); color: var(--pastel-sky-ink); }

.thumb { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; font-size: 15px; font-weight: 700; flex-shrink: 0; }
.cell { display: flex; align-items: center; gap: 12px; min-width: 0; }
.cell__main { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.cell__title { font-weight: 600; line-height: 1.3; }
.cell__sub { font-size: var(--fs-footnote); color: var(--color-text-secondary); }

.row-actions { display: flex; gap: 2px; justify-content: flex-end; }
.act {
  width: 34px; height: 34px; border-radius: 50%; border: 0; display: grid; place-items: center; background: transparent;
  color: var(--color-text-secondary); cursor: pointer; text-decoration: none;
  transition: background-color var(--duration-fast), color var(--duration-fast);
}
.act:hover { background: var(--color-accent-light); color: var(--color-accent-ink); }

.toolbar { display: flex; flex-direction: column; gap: 12px; padding: 16px 20px; }
.toolbar__row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.toolbar .search { flex: 1; min-width: 260px; max-width: 420px; }
.toolbar .select { width: auto; min-width: 150px; border-radius: 99px; height: 40px; }
.divider-v { width: 1px; height: 20px; background: var(--color-divider); }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }

.clickable-row { cursor: pointer; }
.table-scroll { overflow-x: auto; }
.state-block { display: flex; flex-direction: column; gap: 12px; padding: 20px; }
.pager { display: flex; align-items: center; gap: 12px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

@media (max-width: 768px) {
  .hide-mobile { display: none; }
}
</style>
