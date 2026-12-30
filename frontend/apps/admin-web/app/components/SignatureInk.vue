<script setup lang="ts">
const props = defineProps<{ strokes: { x: number; y: number }[][] }>()

const ink = computed(() => {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  const paths = props.strokes.map(stroke => {
    const points = stroke.map(({ x, y }) => {
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      return `${x} ${y}`
    })
    if (points.length === 1) points.push(points[0]!)
    return 'M ' + points.join(' L ')
  })
  return { paths, viewBox: [left - 10, top - 10, right - left + 20, bottom - top + 20].join(' ') }
})
</script>

<template>
  <svg role="img" aria-label="會員簽名" :viewBox="ink.viewBox" fill="none" stroke="#1c1c1e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path v-for="(path, i) in ink.paths" :key="i" :d="path" />
  </svg>
</template>

<style scoped>
svg { display: block; width: 100%; height: 120px; background: white; border: 1px solid var(--color-border); border-radius: var(--radius-md); }
</style>
