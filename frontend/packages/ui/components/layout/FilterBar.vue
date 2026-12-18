<script setup lang="ts">
/**
 * FilterBar - 篩選器列組件
 *
 * 提供統一的篩選器區域佈局
 *
 * @example
 * <FilterBar>
 *   <template #search>
 *     <input v-model="search" class="input input-search" placeholder="搜尋..." />
 *   </template>
 *   <template #filters>
 *     <select v-model="status" class="input">...</select>
 *   </template>
 * </FilterBar>
 */

interface Props {
  /** 是否顯示搜尋框插槽 */
  showSearch?: boolean
}

withDefaults(defineProps<Props>(), {
  showSearch: true
})
</script>

<template>
  <div class="filter-bar">
    <div v-if="showSearch && $slots.search" class="search-wrapper">
      <slot name="search" />
    </div>

    <div v-if="$slots.filters" class="filter-group">
      <slot name="filters" />
    </div>

    <!-- Default slot for custom content -->
    <slot />

    <div v-if="$slots.actions" class="filter-actions">
      <slot name="actions" />
    </div>
  </div>
</template>

<style scoped>
.filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-md);
  padding: 12px;
  margin-bottom: var(--space-md);
  border-radius: var(--radius-xl);
  background: var(--color-bg-primary);
  box-shadow: var(--shadow-sm);
}

.search-wrapper {
  flex: 1;
  max-width: 380px;
}

.filter-actions {
  display: flex;
  gap: var(--space-sm);
  margin-left: auto;
}

.filter-group {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

/* pill-shaped controls inside the bar */
.filter-bar :deep(.select) {
  width: auto;
  height: 40px;
  border-radius: var(--radius-full);
  padding-left: 16px;
  font-size: 14px;
  font-weight: 500;
}

@media (max-width: 1024px) {
  .filter-bar {
    flex-direction: column;
    flex-wrap: nowrap; /* a wrapping column sizes each child to its content, wider than a phone */
    align-items: stretch;
  }

  .search-wrapper {
    max-width: none;
  }

  .filter-group {
    flex-wrap: wrap;
  }

  .filter-actions {
    margin-left: 0;
  }
}
</style>
