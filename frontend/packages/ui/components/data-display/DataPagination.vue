<script setup lang="ts">
/**
 * DataPagination - 分頁組件
 *
 * 提供統一的分頁控制
 */

interface Props {
  /** 當前頁碼 */
  modelValue: number
  /** 總頁數 */
  totalPages: number
  /** 上一頁文字 */
  prevLabel?: string
  /** 下一頁文字 */
  nextLabel?: string
  /** 總筆數（提供時顯示「共 N 筆」） */
  total?: number
}

const props = withDefaults(defineProps<Props>(), {
  prevLabel: '上一頁',
  nextLabel: '下一頁',
  total: undefined
})

const emit = defineEmits<{
  'update:modelValue': [value: number]
}>()

const currentPage = computed({
  get: () => props.modelValue,
  set: (value: number) => emit('update:modelValue', value)
})

const canGoPrev = computed(() => currentPage.value > 1)
const canGoNext = computed(() => currentPage.value < props.totalPages)

const goPrev = () => {
  if (canGoPrev.value) {
    currentPage.value--
  }
}

const goNext = () => {
  if (canGoNext.value) {
    currentPage.value++
  }
}
</script>

<template>
  <div v-if="totalPages > 1 || total !== undefined" class="table-footer pagination">
    <span v-if="total !== undefined" class="page-total">共 {{ total }} 筆</span>
    <div v-if="totalPages > 1" class="pager">
      <button
        class="btn btn-tinted-gray btn-small"
        :disabled="!canGoPrev"
        @click="goPrev"
      >
        {{ prevLabel }}
      </button>
      <span class="page-info">
        第 {{ currentPage }} / {{ totalPages }} 頁
      </span>
      <button
        class="btn btn-tinted-gray btn-small"
        :disabled="!canGoNext"
        @click="goNext"
      >
        {{ nextLabel }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.pager {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  margin-left: auto;
}

.page-info {
  font-variant-numeric: tabular-nums;
}
</style>
