<script setup lang="ts">
/**
 * 新增公用教材
 */
import MaterialForm from '~/components/classes/MaterialForm.vue'
import type { TeachingMaterialInput } from '~/composables/useTeachingMaterials'

definePageMeta({
  middleware: 'auth'
})

const toast = useToast()
const { createMaterial } = useTeachingMaterials()
const busy = ref(false)

const handleSubmit = async (input: TeachingMaterialInput) => {
  busy.value = true
  // createMaterial shows the backend's error itself and resolves null on failure
  const created = await createMaterial(input)
  busy.value = false
  if (!created) return
  toast.success('已發布公用教材')
  await navigateTo('/classes/materials')
}
</script>

<template>
  <div class="page">
    <PageHeader title="新增公用教材" description="發布後所有教練都看得到" back-to="/classes/materials" />
    <MaterialForm submit-label="發布教材" :busy="busy" @submit="handleSubmit" />
  </div>
</template>
