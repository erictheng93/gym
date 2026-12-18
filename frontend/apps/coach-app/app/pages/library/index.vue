<template>
  <main class="page--mobile library">
    <header class="lt rise">
      <div>
        <h1>教學資源庫</h1>
        <p>動作示範與訓練資源</p>
      </div>
      <NuxtLink to="/library/new" class="fab" aria-label="新增教學資源">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14" /></svg>
      </NuxtLink>
    </header>

    <div class="segmented seg-lg rise" style="--i: 1">
      <button v-for="t in TYPE_TABS" :key="t.value" :aria-pressed="selectedType === t.value" @click="setTypeFilter(t.value)">
        {{ t.label }}
      </button>
    </div>

    <div class="search rise" style="--i: 2; margin-top: 12px">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z" /></svg>
      <input v-model="searchQuery" class="input" type="search" placeholder="搜尋動作名稱..." aria-label="搜尋教學資源" @input="debouncedSearch" />
    </div>

    <div class="chips rise" style="--i: 3; margin-top: 12px">
      <button v-for="d in DIFFICULTY_CHIPS" :key="d.value" class="chip" :aria-pressed="selectedDifficulty === d.value" @click="toggleDifficultyFilter(d.value)">
        <i :style="{ color: d.color }" />{{ d.label }}
      </button>
    </div>
    <div v-if="displayedMuscleGroups.length" class="chips rise" style="--i: 3">
      <button v-for="muscle in displayedMuscleGroups" :key="muscle" class="chip" :aria-pressed="selectedMuscle === muscle" @click="toggleMuscleFilter(muscle)">
        {{ muscle }}
      </button>
    </div>

    <div v-if="loading" class="state">
      <div class="spin" />
      <p>載入資源中...</p>
    </div>

    <div v-else-if="listError" class="empty-state" role="status">
      <p>{{ listError }}</p>
      <button type="button" class="btn" @click="loadMaterials()">重新載入</button>
    </div>
    <div v-else-if="materials.length === 0" class="empty-state">
      <div class="empty-state__art">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" /></svg>
      </div>
      <h3>沒有找到教學資源</h3>
      <p>嘗試調整篩選條件或新增資源</p>
    </div>

    <div v-else class="grid rise" style="--i: 4">
      <a v-for="(material, index) in materials" :key="material.id" class="mc" :href="`/library/${material.id}`" @click.prevent="goToMaterial(material.id)">
        <div class="mc__t" :class="getTone(index)">
          <img v-if="material.thumbnail_url" :src="material.thumbnail_url" :alt="material.name" />
          <span v-else class="big">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" v-html="TYPE_ICONS[material.type] || TYPE_ICONS.EXERCISE" />
          </span>
          <span class="tp">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" v-html="TYPE_ICONS[material.type] || TYPE_ICONS.EXERCISE" />
            {{ getTypeText(material.type) }}
          </span>
        </div>
        <div class="mc__b">
          <b>{{ material.name }}</b>
          <div class="mc__m">
            <span v-if="material.is_public" class="badge badge-accent">公用</span>
            <span v-if="material.difficulty" class="badge badge--dot" :class="getDifficultyClass(material.difficulty)">{{ getDifficultyText(material.difficulty) }}</span>
            <span v-if="material.muscle_groups?.length">{{ material.muscle_groups[0] }}</span>
          </div>
        </div>
      </a>
    </div>

    <button v-if="materials.length > 0 && materials.length < total" class="loadmore" :disabled="loading" @click="loadMore">
      載入更多<span>{{ materials.length }} / {{ total }}</span>
    </button>
  </main>
</template>

<script lang="ts">
const TYPE_TABS = [
  { value: '', label: '全部' },
  { value: 'EXERCISE', label: '動作' },
  { value: 'VIDEO', label: '影片' },
  { value: 'DOCUMENT', label: '文件' },
]

const DIFFICULTY_CHIPS = [
  { value: 'BEGINNER', label: '初階', color: 'var(--color-success)' },
  { value: 'INTERMEDIATE', label: '中階', color: 'var(--color-warning)' },
  { value: 'ADVANCED', label: '進階', color: 'var(--color-error)' },
]

// Static SVG path markup (not user input), so v-html is safe here
const TYPE_ICONS: Record<string, string> = {
  EXERCISE: '<path d="M6.5 6.5l11 11M21 21l-1-1M3 3l1 1M18 22l4-4M2 6l4-4M3 10l7-7M14 21l7-7"/>',
  VIDEO: '<path d="M5 3l14 9-14 9V3z"/>',
  DOCUMENT: '<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6M9 13h6M9 17h6"/>',
}

const TYPE_TEXTS: Record<string, string> = {
  EXERCISE: '動作',
  VIDEO: '影片',
  DOCUMENT: '文件',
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
const {
  materials,
  muscleGroups,
  loading, listError,
  total,
  fetchMaterials,
  fetchMuscleGroups,
} = useTeachingMaterials()

const searchQuery = ref('')
const selectedMuscle = ref('')
const selectedDifficulty = ref('')
const selectedType = ref('')
const offset = ref(0)
const limit = 20

const displayedMuscleGroups = computed(() => muscleGroups.value.slice(0, 5))

let searchTimeout: ReturnType<typeof setTimeout>
const debouncedSearch = () => {
  clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    offset.value = 0
    loadMaterials()
  }, 300)
}

const setTypeFilter = (type: string) => {
  selectedType.value = type
  offset.value = 0
  loadMaterials()
}

const toggleDifficultyFilter = (difficulty: string) => {
  selectedDifficulty.value = selectedDifficulty.value === difficulty ? '' : difficulty
  offset.value = 0
  loadMaterials()
}

const toggleMuscleFilter = (muscle: string) => {
  selectedMuscle.value = selectedMuscle.value === muscle ? '' : muscle
  offset.value = 0
  loadMaterials()
}

const loadMaterials = async () => {
  await fetchMaterials({
    search: searchQuery.value || undefined,
    muscle_groups: selectedMuscle.value || undefined,
    difficulty: selectedDifficulty.value || undefined,
    type: selectedType.value || undefined,
    limit,
    offset: offset.value,
  })
}

const loadMore = async () => {
  if (loading.value) return
  offset.value += limit
  await fetchMaterials({
    search: searchQuery.value || undefined,
    muscle_groups: selectedMuscle.value || undefined,
    difficulty: selectedDifficulty.value || undefined,
    type: selectedType.value || undefined,
    limit,
    offset: offset.value,
  })
}

const goToMaterial = (id: string) => {
  router.push(`/library/${id}`)
}

const TONES = ['tone-sky', 'tone-mint', 'tone-peach', 'tone-lav', 'tone-rose']
const getTone = (index: number) => TONES[index % TONES.length]
const getTypeText = (type: string) => TYPE_TEXTS[type] || type
const getDifficultyClass = (difficulty: string) => DIFFICULTY_CLASSES[difficulty] || ''
const getDifficultyText = (difficulty: string) => DIFFICULTY_TEXTS[difficulty] || difficulty

onBeforeUnmount(() => {
  if (searchTimeout) clearTimeout(searchTimeout)
})

onMounted(async () => {
  await Promise.all([
    loadMaterials(),
    fetchMuscleGroups(),
  ])
})
</script>

<style scoped>
.lt { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 12px 0 18px; }
.lt h1 { font-size: 34px; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; }
.lt p { margin-top: 4px; font-size: 15px; color: var(--color-text-secondary); }
.fab { width: 48px; height: 48px; flex-shrink: 0; border-radius: 50%; display: grid; place-items: center; color: #fff; background: linear-gradient(180deg, #0071e3, #0068d6); box-shadow: var(--shadow-accent), inset 0 1px 0 rgba(255, 255, 255, 0.18); text-decoration: none; }
.seg-lg { display: flex; width: 100%; }
.seg-lg button { flex: 1; height: 44px; font-size: 14px; }
.search .input { height: 48px; font-size: 16px; }
.search svg { left: 16px; }
.chip { height: 44px; padding: 0 15px; font-size: 14px; }
.chip i { width: 8px; height: 8px; border-radius: 50%; background: currentColor; opacity: 0.9; }
.chips { margin-left: -20px; margin-right: -20px; padding: 2px 20px 6px; gap: 6px; }
.chips + .chips { margin-top: 2px; }
.state { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 48px 0; color: var(--color-text-secondary); }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 16px; }
.mc { border-radius: var(--radius-xl); background: var(--color-bg-primary); box-shadow: var(--shadow-sm); overflow: hidden; display: flex; flex-direction: column; text-decoration: none; transition: transform var(--duration-fast) var(--ease-out); }
.mc:active { transform: scale(0.98); }
.mc__t { position: relative; aspect-ratio: 4 / 3; display: grid; place-items: center; overflow: hidden; }
.mc__t img { width: 100%; height: 100%; object-fit: cover; }
.mc__t::after { content: ''; position: absolute; width: 120px; height: 120px; border-radius: 50%; right: -36px; bottom: -44px; background: rgba(255, 255, 255, 0.35); pointer-events: none; }
.mc__t .big { width: 60px; height: 60px; border-radius: 50%; background: rgba(255, 255, 255, 0.75); display: grid; place-items: center; z-index: 1; }
.dark .mc__t .big { background: rgba(255, 255, 255, 0.16); }
.dark .mc__t::after { background: rgba(255, 255, 255, 0.06); }
.mc__t .tp { position: absolute; left: 10px; top: 10px; z-index: 2; display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 9px 0 7px; border-radius: 99px; background: rgba(255, 255, 255, 0.82); backdrop-filter: blur(8px); font-size: 12px; font-weight: 600; color: #1c1c1e; }
.mc__b { padding: 12px 14px 14px; display: flex; flex-direction: column; gap: 8px; flex: 1; }
.mc__b b { font-size: 16px; font-weight: 700; line-height: 1.3; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: var(--color-text-primary); }
.mc__m { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: auto; font-size: 13px; color: var(--color-text-secondary); }
.mc__m .badge { height: 22px; }

@media (min-width: 1024px) {
  .page--mobile.library { max-width: 1040px; }
  .lt { padding: 26px 0 20px; align-items: center; }
  .seg-lg { width: 400px; }
  .search { max-width: 480px; }
  .chips { margin-left: 0; margin-right: 0; padding-left: 0; padding-right: 0; flex-wrap: wrap; }
  .grid { grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; }
  .mc { transition: transform var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out); }
  .mc:hover { box-shadow: var(--shadow-md); }
}
/* desktop: the add button carries its label, an icon-only circle is a phone pattern */
@media (min-width: 1024px) {
  .fab { width: auto; height: 44px; padding: 0 18px 0 14px; border-radius: var(--radius-full); display: inline-flex; align-items: center; gap: 6px; font-size: 15px; font-weight: 600; }
  .fab::after { content: attr(aria-label); }
}
</style>
