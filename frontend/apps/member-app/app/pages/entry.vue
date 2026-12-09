<script setup lang="ts">
definePageMeta({ layout: false })
onMounted(() => window.history.replaceState(window.history.state, '', window.location.pathname))
</script>

<template>
  <main class="page--mobile">
    <h1 class="large-title">會員入場</h1>
    <p role="status">請在櫃台出示會員入場碼，由櫃台人員掃描。</p>
    <NuxtLink to="/">開啟會員入場碼</NuxtLink>
  </main>
</template>
