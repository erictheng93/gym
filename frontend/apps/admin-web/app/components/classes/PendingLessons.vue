<script setup lang="ts">
import type { PendingLesson } from '~/composables/useClasses'

const props = defineProps<{ coachId?: string }>()
const { fetchPendingLessons } = useClasses()
const lessons = ref<PendingLesson[]>([])
onMounted(async () => { lessons.value = await fetchPendingLessons(props.coachId) })
</script>

<template>
  <section v-if="lessons.length" class="card card-pad pending">
    <h2 class="title-3">待處理課程 · {{ lessons.length }} 堂</h2>
    <p class="text-secondary">教練已不可在該店授課，請確認是否更換教練或取消課程。</p>
    <NuxtLink v-for="row in lessons" :key="row.id" :to="row.type === 'GROUP' ? '/classes/' + row.classId : '/pt'">
      <span>{{ row.title }}{{ row.memberName ? ' · ' + row.memberName : '' }} · {{ row.coachName }}</span>
      <span class="text-secondary">{{ row.branchName }} · {{ row.sessionDate }} {{ row.startTime.slice(0, 5) }}–{{ row.endTime.slice(0, 5) }}</span>
    </NuxtLink>
  </section>
</template>

<style scoped>
.pending { margin-bottom: var(--space-lg); overflow-wrap: anywhere; }
.pending p { margin: var(--space-xs) 0 var(--space-sm); }
.pending a {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: var(--space-xs) var(--space-md); min-height: 44px; padding-block: var(--space-sm);
  color: var(--color-accent); border-top: 1px solid var(--color-divider);
}
</style>
