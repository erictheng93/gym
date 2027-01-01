<script setup lang="ts">
/**
 * 編輯公用教材
 */
import MaterialForm from '~/components/classes/MaterialForm.vue'
import type { TeachingMaterial, TeachingMaterialInput } from '~/composables/useTeachingMaterials'
import { validateUUIDParam } from '~/utils/validation'

definePageMeta({
  middleware: 'auth',
  validate: validateUUIDParam('materialId')
})

const route = useRoute()
const toast = useToast()
const { confirm } = useConfirm()
const { getMaterial, updateMaterial, deleteMaterial } = useTeachingMaterials()

const materialId = route.params.materialId as string
const material = ref<TeachingMaterial | null>(null)
const isLoading = ref(true)
const busy = ref<'' | 'save' | 'delete'>('')

onMounted(async () => {
  try {
    material.value = await getMaterial(materialId)
  } finally {
    isLoading.value = false
  }
})

const handleSubmit = async ({ type: _type, ...input }: TeachingMaterialInput) => {
  if (busy.value) return
  busy.value = 'save'
  try {
    // Empty fields are sent as cleared, so removing a value in the form removes it on the server
    const saved = await updateMaterial(materialId, {
      ...input, description: input.description ?? '', difficulty: input.difficulty ?? '', video_url: input.video_url ?? null
    })
    if (!saved) return
    toast.success('教材已更新')
    await navigateTo('/classes/materials')
  } finally {
    busy.value = ''
  }
}

const handleDelete = async () => {
  const confirmed = await confirm({
    title: '刪除教材',
    message: `確定要刪除「${material.value?.name}」嗎？教練將不再看到這份教材。`,
    confirmText: '確定刪除',
    confirmVariant: 'danger'
  })
  if (!confirmed || busy.value) return
  busy.value = 'delete'
  try {
    if (!await deleteMaterial(materialId)) return
    toast.success('教材已刪除')
    await navigateTo('/classes/materials')
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div class="page">
    <PageHeader title="編輯公用教材" :description="material?.name" back-to="/classes/materials" />
    <div v-if="isLoading" class="skeleton form-skeleton" aria-busy="true"></div>
    <div v-else-if="!material" class="empty-state card card-pad">
      <div class="empty-state__title">找不到教材</div>
      <NuxtLink to="/classes/materials" class="btn btn-primary">回到教材列表</NuxtLink>
    </div>
    <MaterialForm v-else :initial="material" :submit-label="busy === 'save' ? '儲存中…' : '儲存變更'" :busy="!!busy" @submit="handleSubmit">
      <template #actions>
        <button type="button" class="btn btn-danger delete" :disabled="!!busy" @click="handleDelete">{{ busy === 'delete' ? '刪除中…' : '刪除教材' }}</button>
      </template>
    </MaterialForm>
  </div>
</template>

<style scoped>
.form-skeleton { height: 480px; border-radius: var(--radius-2xl); }
.delete { margin-right: auto; }
</style>
