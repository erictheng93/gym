<template>
  <main class="page--mobile">
    <button type="button" class="back rise" @click="router.back()">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 19l-7-7 7-7" /></svg>返回
    </button>

    <div v-if="loading" class="state"><div class="spin" /></div>

    <div v-else-if="detailError" class="empty-state" role="status">
      <p>{{ detailError }}</p>
      <button type="button" class="btn" @click="loadDetails">重新載入</button>
    </div>
    <div v-else-if="!material" class="state state--text">找不到教學資源</div>

    <template v-else>
      <div class="media tone-sky rise" style="--i: 1">
        <video v-if="material.type === 'VIDEO' && material.video_url" :src="material.video_url" controls class="media__fill" />
        <img v-else-if="material.thumbnail_url" :src="material.thumbnail_url" :alt="material.name" class="media__fill" />
        <span v-else class="big">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" v-html="typeIcon(material.type)" />
        </span>
        <span class="tp">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" v-html="typeIcon(material.type)" />
          {{ getTypeText(material.type) }}
        </span>
      </div>

      <div class="tl rise" style="--i: 2">
        <div>
          <h1>{{ material.name }}</h1>
          <div class="bd">
            <span v-if="material.difficulty" class="badge badge--dot" :class="getDifficultyClass(material.difficulty)">{{ getDifficultyText(material.difficulty) }}</span>
            <span v-if="material.is_public" class="badge badge-accent">公用</span>
            <span v-if="material.category" class="badge">{{ material.category }}</span>
          </div>
        </div>
        <button v-if="!material.is_public" type="button" class="edit" aria-label="編輯資源" @click="router.push(`/library/${material.id}/edit`)">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
        </button>
      </div>

      <div class="bento">
        <div v-if="material.muscle_groups?.length" class="card card-pad span-12 rise" style="--i: 3">
          <h3>目標肌群</h3>
          <div class="tags"><span v-for="muscle in material.muscle_groups" :key="muscle" class="t-b">{{ muscle }}</span></div>
        </div>
        <div v-if="material.equipment?.length" class="card card-pad span-12 rise" style="--i: 3">
          <h3>所需器材</h3>
          <div class="tags"><span v-for="equip in material.equipment" :key="equip" class="t-g">{{ equip }}</span></div>
        </div>
        <div v-if="material.description" class="card card-pad span-12 rise" style="--i: 4">
          <h3>說明</h3>
          <p class="desc">{{ material.description }}</p>
        </div>
      </div>

      <template v-if="material.instructions?.length">
        <div class="sec rise" style="--i: 5"><h2>動作步驟</h2></div>
        <div class="card steps rise" style="--i: 5">
          <div v-for="(step, idx) in material.instructions" :key="idx" class="st">
            <i>{{ idx + 1 }}</i><span>{{ step }}</span>
          </div>
        </div>
      </template>

      <div v-if="material.tips?.length || material.common_mistakes?.length" class="bento hints">
        <div v-if="material.tips?.length" class="card hint tone-peach span-12 rise" style="--i: 6">
          <h3>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 22h4M12 2a7 7 0 00-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0012 2z" /></svg>教學提示
          </h3>
          <ul><li v-for="(tip, idx) in material.tips" :key="idx">{{ tip }}</li></ul>
        </div>
        <div v-if="material.common_mistakes?.length" class="card hint tone-rose span-12 rise" style="--i: 7">
          <h3>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" /></svg>常見錯誤
          </h3>
          <ul><li v-for="(mistake, idx) in material.common_mistakes" :key="idx">{{ mistake }}</li></ul>
        </div>
      </div>

      <template v-if="material.related_materials?.length">
        <div class="sec rise" style="--i: 8"><h2>相關動作</h2></div>
        <div class="list rel rise" style="--i: 8">
          <div v-for="related in material.related_materials" :key="related.id" class="list-row list-row--interactive" style="--divider-inset: 76px" role="link" tabindex="0" @click="router.push(`/library/${related.id}`)" @keydown.enter="router.push(`/library/${related.id}`)">
            <span class="th tone-mint">
              <img v-if="related.thumbnail_url" :src="related.thumbnail_url" :alt="related.name" />
              <svg v-else width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 6.5l11 11M21 21l-1-1M3 3l1 1M18 22l4-4M2 6l4-4M3 10l7-7M14 21l7-7" /></svg>
            </span>
            <span class="list-row__main"><span class="list-row__title">{{ related.name }}</span></span>
            <svg class="list-row__chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6" /></svg>
          </div>
        </div>
      </template>

      <p class="foot">
        建立時間：{{ formatDate(material.created_at) }}<template v-if="material.created_by_name"> · 建立者：{{ material.created_by_name }}</template>
      </p>
    </template>
  </main>
</template>

<script lang="ts">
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

const libraryDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
})
</script>

<script setup lang="ts">
import type { TeachingMaterial } from '~/types/coach'

definePageMeta({
  middleware: 'auth',
})

const route = useRoute()
const router = useRouter()
const { detailError, getMaterial } = useTeachingMaterials()

const loading = ref(true)
const material = ref<TeachingMaterial | null>(null)

const typeIcon = (type: string) => TYPE_ICONS[type] || TYPE_ICONS.EXERCISE

const getTypeText = (type: string) => {
  return TYPE_TEXTS[type] || type
}

const getDifficultyClass = (difficulty: string) => {
  return DIFFICULTY_CLASSES[difficulty] || ''
}

const getDifficultyText = (difficulty: string) => {
  return DIFFICULTY_TEXTS[difficulty] || difficulty
}

const formatDate = (dateStr: string) => {
  if (!dateStr) return '—'
  const date = new Date(dateStr)
  if (Number.isNaN(date.getTime())) return dateStr
  return libraryDateFormatter.format(date)
}

async function loadDetails() {
  loading.value = true
  try {
    material.value = await getMaterial(route.params.id as string)
  } finally {
    loading.value = false
  }
}

onMounted(loadDetails)
</script>

<style scoped>
.back { display: inline-flex; align-items: center; gap: 2px; height: 44px; margin: 4px 0 0 -10px; padding: 0 14px 0 6px; border: 0; background: none; color: var(--color-accent); font: 600 16px/1 var(--font-body); }
.state { display: flex; justify-content: center; padding: 48px 0; color: var(--color-accent); }
.state--text { color: var(--color-text-secondary); }
.edit { width: 48px; height: 48px; border-radius: 50%; border: 0; display: grid; place-items: center; background: var(--color-accent-light); color: var(--color-accent-ink); flex-shrink: 0; }
.media { position: relative; aspect-ratio: 16 / 9; border-radius: var(--radius-2xl); display: grid; place-items: center; overflow: hidden; box-shadow: var(--shadow-md); }
.media__fill { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; z-index: 1; }
.media::after { content: ''; position: absolute; width: 220px; height: 220px; border-radius: 50%; right: -60px; bottom: -90px; background: rgba(255, 255, 255, 0.35); pointer-events: none; }
.media .big { width: 84px; height: 84px; border-radius: 50%; background: rgba(255, 255, 255, 0.78); display: grid; place-items: center; z-index: 1; }
.dark .media .big { background: rgba(255, 255, 255, 0.16); }
.dark .media::after { background: rgba(255, 255, 255, 0.06); }
.media .tp { position: absolute; left: 14px; top: 14px; z-index: 2; display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 12px 0 10px; border-radius: 99px; background: rgba(255, 255, 255, 0.85); font-size: 13px; font-weight: 600; color: #1c1c1e; }
.tl { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin: 18px 0 6px; }
.tl h1 { font-size: 30px; line-height: 1.2; font-weight: 700; letter-spacing: -0.01em; }
.bd { display: flex; gap: 8px; margin-top: 10px; }
.bd .badge { height: 26px; padding: 0 12px; font-size: 13px; }
.bento { margin-top: 20px; gap: 12px; }
.bento.hints { margin-top: 12px; }
.card h3 { font-size: 13px; font-weight: 600; color: var(--color-text-secondary); margin-bottom: 10px; }
.desc { font-size: 15px; line-height: 1.6; white-space: pre-wrap; }
.tags { display: flex; flex-wrap: wrap; gap: 8px; }
.tags span { display: inline-flex; align-items: center; height: 36px; padding: 0 16px; border-radius: 99px; font-size: 14px; font-weight: 600; }
.t-b { background: var(--color-accent-light); color: var(--color-accent-pressed); }
.t-g { background: var(--color-bg-tertiary); color: var(--color-text-primary); }
.steps { padding: 6px 20px; }
.st { display: flex; gap: 14px; padding: 14px 0; font-size: 16px; line-height: 1.6; }
.st + .st { border-top: 1px solid var(--color-divider); }
.st i { width: 32px; height: 32px; border-radius: 50%; flex-shrink: 0; display: grid; place-items: center; font-style: normal; font-size: 15px; font-weight: 700; background: var(--color-accent-fill); color: #fff; margin-top: 1px; }
.hint { padding: 18px 20px; display: flex; flex-direction: column; gap: 12px; }
.hint h3 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 15px; font-weight: 700; color: inherit; }
.hint ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; font-size: 15px; line-height: 1.55; color: var(--color-text-primary); }
.hint li { display: flex; gap: 10px; }
.hint li::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex-shrink: 0; margin-top: 9px; opacity: 0.7; }
.rel .list-row { min-height: 68px; }
.rel .th { width: 48px; height: 48px; border-radius: 14px; display: grid; place-items: center; flex-shrink: 0; overflow: hidden; }
.rel .th img { width: 100%; height: 100%; object-fit: cover; }
.foot { margin-top: 20px; text-align: center; font-size: 13px; color: var(--color-text-secondary); }
</style>
