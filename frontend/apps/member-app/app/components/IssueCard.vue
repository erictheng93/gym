<script setup lang="ts">
/**
 * Issue Card Component
 * One row of the issue list (render inside a `.list` container)
 */
import type { Issue } from '../composables/useIssues'

const props = defineProps<{
  issue: Issue
}>()

const { getTypeLabel, getTypeSvg, getTypeTile } = useIssues()

const emit = defineEmits<{
  click: [issue: Issue]
}>()

const shortDate = computed(() => {
  const d = new Date(props.issue.created_at)
  return isNaN(d.getTime()) ? '—' : `${d.getMonth() + 1}月${d.getDate()}日`
})
</script>

<template>
  <button type="button" class="list-row list-row--interactive issue-row" @click="emit('click', props.issue)">
    <span class="tile" :style="{ background: `var(--pastel-${getTypeTile(issue.type)})`, color: `var(--pastel-${getTypeTile(issue.type)}-ink)` }">
      <!-- eslint-disable-next-line vue/no-v-html -- static trusted icon markup -->
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="getTypeSvg(issue.type)" />
    </span>
    <span class="list-row__main">
      <span class="issue-title">{{ issue.title }}</span>
      <span class="issue-meta">
        <IssueStatusBadge :status="issue.status" />
        {{ getTypeLabel(issue.type) }}<span aria-hidden="true">·</span>{{ shortDate }}
      </span>
    </span>
    <span class="list-row__chevron issue-chev">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg>
    </span>
  </button>
</template>

<style scoped>
.issue-row {
  align-items: flex-start;
  gap: 14px;
  min-height: 88px;
  padding: 16px;
  width: 100%;
  border: 0;
  background: transparent;
  text-align: left;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.tile {
  width: 40px;
  height: 40px;
  border-radius: 13px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  margin-top: 2px;
}
.issue-title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: var(--fs-body);
  font-weight: 600;
  line-height: 1.4;
  color: var(--color-text-primary);
}
.issue-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
  font-size: var(--fs-footnote);
  color: var(--color-text-secondary);
}
.issue-chev {
  align-self: center;
}
</style>
