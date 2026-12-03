<script setup lang="ts">
interface Props {
  membersPercent?: number
  employeesPercent?: number
  branchesPercent?: number
}

const props = defineProps<Props>()

const health = computed(() => {
  const maxPercent = Math.max(
    props.membersPercent || 0,
    props.employeesPercent || 0,
    props.branchesPercent || 0
  )

  if (maxPercent >= 90) return { label: '危險', cls: 'badge-error' }
  if (maxPercent >= 80) return { label: '警告', cls: 'badge-warning' }
  if (maxPercent >= 50) return { label: '良好', cls: 'badge-accent' }
  return { label: '健康', cls: 'badge-success' }
})
</script>

<template>
  <span class="badge badge--dot" :class="health.cls">{{ health.label }}</span>
</template>
