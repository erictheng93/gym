<script setup lang="ts">
/**
 * 編輯課程頁面 (PATCH /api/classes/:id)
 */
import { PAGES } from '~/constants'
import ClassForm from '~/components/classes/ClassForm.vue'
import type { ApiClassDetail, ClassInput } from '~/composables/useClasses'

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const toast = useToast()
const { getClass, updateClass } = useClasses()

const classId = computed(() => String(route.params.classId))
const classItem = ref<ApiClassDetail | null>(null)
const isLoading = ref(true)
const isSubmitting = ref(false)

onMounted(async () => {
  classItem.value = await getClass(classId.value)
  isLoading.value = false
})

const handleSubmit = async (input: ClassInput) => {
  isSubmitting.value = true
  try {
    const result = await updateClass(classId.value, input)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    toast.success('課程已更新')
    await navigateTo(`/classes/${classId.value}`)
  } finally {
    isSubmitting.value = false
  }
}
</script>

<template>
  <div class="page">
    <PageHeader :title="PAGES.CLASSES.EDIT_CLASS" :description="classItem?.name" :back-to="`/classes/${classId}`" back-label="課程詳情" />
    <div v-if="isLoading" class="card card-pad loading" role="status" aria-label="載入中">
      <div class="skeleton" style="height: 24px; width: 30%" />
      <div class="skeleton" style="height: 44px" />
      <div class="skeleton" style="height: 44px" />
    </div>
    <div v-else-if="!classItem" class="card empty-state">
      <h2 class="empty-state__title">找不到此課程</h2>
      <NuxtLink to="/classes" class="btn btn-secondary">返回課程管理</NuxtLink>
    </div>
    <ClassForm
      v-else
      :initial="classItem"
      :submitting="isSubmitting"
      :submit-label="isSubmitting ? '儲存中…' : '儲存變更'"
      :cancel-to="`/classes/${classId}`"
      @submit="handleSubmit"
    />
  </div>
</template>

<style scoped>
.loading {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
  max-width: 860px;
}
</style>
