<script setup lang="ts">
// Initialize theme on client side
if (import.meta.client) {
  useTheme()
}

// Get branding configuration
const { fullBrandName } = useBranding('admin')

// Launch screen state - starts visible, fades out when app is ready
const isAppReady = ref(false)

let rafId: number | null = null

onMounted(() => {
  rafId = requestAnimationFrame(() => {
    isAppReady.value = true
    rafId = null
  })
})

onUnmounted(() => {
  if (rafId !== null) window.cancelAnimationFrame(rafId)
})
</script>

<template>
  <!-- Apple-style Launch Screen (SSR rendered, fades out) -->
  <div id="launch-screen" :class="{ hide: isAppReady }">
    <div class="logo">
      <div class="logo-icon">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10" />
          <path d="M16 12h-4v5" />
          <path d="M12 7v5" />
        </svg>
      </div>
      <span class="logo-text">{{ fullBrandName }}</span>
    </div>
    <div class="loading-dots">
      <span />
      <span />
      <span />
    </div>
  </div>

  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>

  <!-- Global Components (ClientOnly to prevent hydration mismatch from Teleport) -->
  <ClientOnly>
    <ToastContainer />
    <ConfirmDialog />
  </ClientOnly>
</template>
