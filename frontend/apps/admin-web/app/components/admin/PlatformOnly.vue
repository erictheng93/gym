<!-- Shown on platform-level pages (tenant management) when the API answers 403 for a tenant admin -->
<template>
  <section class="card empty-state platform-only rise">
    <span class="empty-state__art">
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="4" y="11" width="16" height="10" rx="2" />
        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
      </svg>
    </span>
    <p class="empty-state__title">需要平台管理員權限</p>
    <p class="empty-state__desc">租戶管理僅限平台管理員使用。如需存取，請聯絡平台管理員。</p>
    <NuxtLink to="/" class="btn btn-secondary">回到儀表板</NuxtLink>
  </section>
</template>

<style scoped>
.platform-only { padding: 56px 24px; }
</style>
