<template>
  <fieldset class="pt-partners">
    <legend>選擇夥伴 · 目前 {{ exclude.length + selected.length }}／{{ size }} 人</legend>
    <p v-if="loading" role="status">載入學員中…</p>
    <p v-else-if="listError" role="alert">
      {{ listError }} <button class="btn btn-secondary" type="button" @click="load">重試</button>
    </p>
    <p v-else-if="!available.length">沒有其他可選的學員</p>
    <div v-else class="roster">
      <label v-for="student in available" :key="student.id">
        <input
          v-model="selected" type="checkbox" :value="student.id"
          :disabled="disabled || (selected.length + exclude.length >= size && !selected.includes(student.id))"
        >
        {{ student.full_name }} <small>{{ student.member_code }}</small>
      </label>
    </div>
  </fieldset>
</template>

<script setup lang="ts">
const props = defineProps<{ size: number; exclude: string[]; disabled: boolean }>()
const selected = defineModel<string[]>({ required: true })
const { students, fetchStudents, loading, listError } = useStudents()
const available = computed(() => students.value.filter(student => !props.exclude.includes(student.id)))
const load = () => fetchStudents({ status: 'ACTIVE', limit: 100 }, true)
onMounted(load)
</script>

<style scoped>
.pt-partners { min-width: 0; border: 0; padding: 0; margin: 12px 0 0; }
.pt-partners legend { padding: 0; font-weight: 600; }
.roster { max-height: 200px; overflow-y: auto; margin-top: 8px; background: var(--color-bg-secondary); border-radius: var(--radius-lg); }
.roster label { display: flex; align-items: center; gap: 8px; padding: 0 12px; min-height: 44px; overflow-wrap: anywhere; cursor: pointer; }
.roster label:has(:disabled) { color: var(--color-text-secondary); cursor: default; }
.roster input { flex-shrink: 0; width: 18px; height: 18px; accent-color: var(--color-accent); }
.roster small { margin-left: auto; color: var(--color-text-secondary); }
</style>
