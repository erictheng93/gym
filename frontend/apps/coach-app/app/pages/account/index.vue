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
  <div class="page--mobile acct">
    <header class="acct__hd">
      <h1>個人資料</h1>
      <h2>{{ coach?.full_name }}</h2>
    </header>
    <div class="acct__grid">
      <dl class="list acct__details">
        <div v-for="[label, value] in details" :key="label" class="list-row">
          <dt class="acct__k">{{ label }}</dt>
          <dd class="acct__v">{{ value || '—' }}</dd>
        </div>
      </dl>
      <nav class="list" aria-label="帳號功能">
        <NuxtLink to="/availability" class="list-row list-row--interactive">教練可預約時段</NuxtLink>
        <NuxtLink to="/account/makeup" class="list-row list-row--interactive">補打卡申請</NuxtLink>
        <NuxtLink to="/account/notifications" class="list-row list-row--interactive">通知</NuxtLink>
        <NuxtLink to="/account/settings" class="list-row list-row--interactive">設定</NuxtLink>
      </nav>
    </div>
  </div>
</template>

<style scoped>
.acct { display: grid; gap: 16px; align-content: start; padding-top: 16px; }
.acct dl { margin: 0; padding: 0; }
.acct__hd h2 { margin: 0; }
.acct__hd h1 { font-size: 34px; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; color: var(--color-text-primary); }
.acct__hd h2 { margin-top: 4px; font-size: 17px; font-weight: 600; color: var(--color-text-secondary); }
.acct__grid { display: grid; gap: 16px; align-items: start; }
.acct__k { flex: 0 0 5.5em; font-size: 14px; color: var(--color-text-secondary); }
.acct__v { flex: 1; min-width: 0; overflow-wrap: anywhere; color: var(--color-text-primary); }
.acct .list-row { min-height: 56px; }
.acct nav .list-row { color: var(--color-accent-ink); font-weight: 500; }

@media (min-width: 1024px) {
  .acct { max-width: 1040px; margin-inline: auto; padding-top: 26px; }
  .acct__grid { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); }
}
</style>
