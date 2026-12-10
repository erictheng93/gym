<script setup lang="ts">
definePageMeta({ middleware: 'auth' })

const { coach } = useCoachAuth()
const details = computed(() => [
  ['員工編號', coach.value?.employee_code],
  ['分店', coach.value?.branch_name],
  ['職稱', typeof coach.value?.job_title === 'string' ? coach.value.job_title : coach.value?.job_title?.name],
  ['電子郵件', coach.value?.email],
  ['電話', coach.value?.phone],
])
</script>

<template>
  <div class="page">
    <h1>個人資料</h1>
    <h2>{{ coach?.full_name }}</h2>
    <dl class="list">
      <div v-for="[label, value] in details" :key="label" class="list-row">
        <dt>{{ label }}</dt>
        <dd>{{ value || '—' }}</dd>
      </div>
    </dl>
    <nav class="list" aria-label="帳號功能">
      <NuxtLink to="/availability" class="list-row list-row--interactive">教練可預約時段</NuxtLink>
      <NuxtLink to="/account/makeup" class="list-row list-row--interactive">補打卡申請</NuxtLink>
      <NuxtLink to="/account/notifications" class="list-row list-row--interactive">通知</NuxtLink>
      <NuxtLink to="/account/settings" class="list-row list-row--interactive">設定</NuxtLink>
    </nav>
  </div>
</template>
