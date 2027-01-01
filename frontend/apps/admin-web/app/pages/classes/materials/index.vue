<script setup lang="ts">
/**
 * 公用教材列表（決策 22）：店長發布、所有教練可見；教練的私人教材不會出現在這裡。
 */
import { MATERIAL_TYPE_LABELS, DIFFICULTY_LABELS } from '~/composables/useTeachingMaterials'

definePageMeta({
  middleware: 'auth'
})

const { materials, isLoading, fetchMaterials } = useTeachingMaterials()

onMounted(fetchMaterials)
</script>

<template>
  <div class="page">
    <PageHeader
      title="公用教材"
      description="發布給所有教練使用的動作、影片與文件"
      action-label="新增教材"
      action-to="/classes/materials/new"
      action-icon="plus"
    />

    <div v-if="isLoading && !materials.length" class="grid" aria-busy="true">
      <div v-for="n in 4" :key="n" class="skeleton tile-skeleton"></div>
    </div>

    <div v-else-if="!materials.length" class="empty-state card card-pad">
      <div class="empty-state__title">尚無公用教材</div>
      <div class="empty-state__desc">教練自己建立的教材只有本人看得到；在這裡新增的教材所有教練都看得到。</div>
      <NuxtLink to="/classes/materials/new" class="btn btn-primary">新增教材</NuxtLink>
    </div>

    <div v-else class="grid" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
      <NuxtLink v-for="m in materials" :key="m.id" :to="`/classes/materials/${m.id}`" class="card card-pad tile">
        <div class="tile__top">
          <AppBadge :label="MATERIAL_TYPE_LABELS[m.type] ?? m.type" variant="accent" />
          <span class="footnote">{{ m.category }}</span>
        </div>
        <div class="tile__name">{{ m.name }}</div>
        <div class="tile__meta footnote">
          <span v-if="m.difficulty">{{ DIFFICULTY_LABELS[m.difficulty] ?? m.difficulty }}</span>
          <span v-if="m.muscle_groups?.length">{{ m.muscle_groups.join('、') }}</span>
        </div>
      </NuxtLink>
    </div>
  </div>
</template>

<style scoped>
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: var(--card-gap); }
.tile { display: flex; flex-direction: column; gap: 10px; color: inherit; text-decoration: none; transition: transform var(--duration-normal) var(--ease-out); }
.tile:hover { transform: translateY(-2px); }
.tile__top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.tile__name { font-size: var(--fs-headline); font-weight: 600; }
.tile__meta { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--color-text-secondary); }
.tile-skeleton { height: 128px; border-radius: var(--radius-2xl); }
</style>
