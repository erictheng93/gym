<script setup lang="ts">
import type { NuxtError } from '#app'

defineProps<{ error: NuxtError }>()
</script>

<template>
  <main class="page">
    <h1>{{ error.statusCode === 404 ? '找不到頁面' : '頁面載入失敗' }}</h1>
    <p>{{ error.statusCode === 404 ? '您開啟的頁面不存在或已移除。' : '請稍後再試。' }}</p>
    <button class="btn" type="button" @click="clearError({ redirect: '/' })">回到教練首頁</button>
  </main>
</template>
