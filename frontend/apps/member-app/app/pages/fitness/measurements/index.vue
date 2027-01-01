<script setup lang="ts">
import { taipeiDate } from '@gym-nexus/shared/utils'
/**
 * Measurements List Page
 * View body measurement history and trends
 */

definePageMeta({
  middleware: 'auth',
})

const router = useRouter()
const { measurements: history, isLoading, fetchMeasurements, formatDate, deleteMeasurement } = useMeasurements()
const toast = useToast()

// Period selection
const { lastSyncAt } = useOfflineSync()
const selectedPeriod = ref('30')
const today = ref(taipeiDate.format(new Date()))
function periodStart(days: number) {
  const date = new Date(today.value + 'T00:00:00Z')
  date.setUTCDate(date.getUTCDate() - days + 1)
  return date.toISOString().slice(0, 10)
}
const measurements = computed(() => {
  const start = periodStart(Number(selectedPeriod.value))
  return history.value.filter(row => row.date >= start && row.date <= today.value)
})
async function loadHistory() {
  today.value = taipeiDate.format(new Date())
  await fetchMeasurements({ start_date: periodStart(90), end_date: today.value })
}
onMounted(loadHistory)
watch(lastSyncAt, loadHistory)

const navigateToNew = () => {
  router.push('/fitness/measurements/new')
}

const pendingDeleteId = ref<string | null>(null)

const handleDelete = async () => {
  const id = pendingDeleteId.value
  pendingDeleteId.value = null
  if (!id) return

  const result = await deleteMeasurement(id)
  if (result.success) {
    toast.success(result.message || '記錄已刪除')
  } else {
    toast.error(result.message)
  }
}
</script>

<template>
  <main class="page--mobile">
    <header class="hd">
      <div class="nav-row">
        <NuxtLink to="/fitness" class="nav-btn" aria-label="返回">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </NuxtLink>
        <button class="nav-btn nav-btn--accent" aria-label="記錄體態" @click="navigateToNew">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </button>
      </div>
      <h1 class="large-title">體態記錄</h1>
      <p class="lede">過去 {{ selectedPeriod }} 天的變化趨勢 · {{ measurements.length }} 筆記錄</p>
    </header>

    <div v-if="isLoading && history.length === 0" class="empty-state">
      <div class="loading-spinner spin" aria-hidden="true" />
      <p class="empty-state__desc">載入中...</p>
    </div>

    <template v-else>
      <div class="segmented seg-full" role="group" aria-label="期間">
        <button
          v-for="(label, days) in { '7': '7 天', '30': '30 天', '90': '90 天' }"
          :key="days"
          type="button"
          :aria-pressed="selectedPeriod === days"
          @click="selectedPeriod = days"
        >
          {{ label }}
        </button>
      </div>

      <div v-if="measurements.length > 0" class="charts">
        <MeasurementChart
          v-if="measurements.some(m => m.weight)"
          featured
          :measurements="measurements"
          metric="weight"
          label="體重"
          unit="kg"
        />
        <div class="mini-grid">
          <MeasurementChart
            v-if="measurements.some(m => m.body_fat)"
            :measurements="measurements"
            metric="body_fat"
            label="體脂率"
            unit="%"
            color="var(--pastel-lavender-ink)"
          />
          <MeasurementChart
            v-if="measurements.some(m => m.muscle_mass)"
            :measurements="measurements"
            metric="muscle_mass"
            label="肌肉量"
            unit="kg"
            color="var(--pastel-mint-ink)"
          />
        </div>
      </div>

      <div v-if="measurements.length === 0" class="empty-state">
        <div class="empty-state__art">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
          </svg>
        </div>
        <h3 class="empty-state__title">還沒有體態記錄</h3>
        <p class="empty-state__desc">開始追蹤你的體態變化</p>
        <button class="btn btn-primary" @click="navigateToNew">
          記錄第一筆數據
        </button>
      </div>

      <section v-else class="sec">
        <h2 class="sec-title">歷史記錄</h2>
        <div class="list" :class="{ 'is-refreshing': isLoading }" :aria-busy="isLoading">
          <div v-for="m in measurements" :key="m.id" class="list-row hist-row">
            <div class="list-row__main">
              <div class="list-row__title hist-date">{{ formatDate(m.date) }}</div>
              <div class="hist-vals">
                <div v-if="m.weight"><b>{{ m.weight }}</b><span>體重 kg</span></div>
                <div v-if="m.body_fat"><b>{{ m.body_fat }}%</b><span>體脂</span></div>
                <div v-if="m.muscle_mass"><b>{{ m.muscle_mass }}</b><span>肌肉 kg</span></div>
                <div v-if="m.bmi"><b>{{ m.bmi }}</b><span>BMI</span></div>
              </div>
            </div>
            <button class="hist-del" :aria-label="`刪除 ${formatDate(m.date)} 紀錄`" @click="pendingDeleteId = m.id">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
            </button>
          </div>
        </div>
      </section>
    </template>

    <AccessibleModal :show="pendingDeleteId !== null" title="刪除記錄" description="確定要刪除此記錄嗎？" size="sm" position="center" @close="pendingDeleteId = null">
      <p class="confirm-text">確定要刪除此記錄嗎？</p>
      <template #footer>
        <button class="btn btn-secondary" @click="pendingDeleteId = null">取消</button>
        <button class="btn btn-solid-danger" @click="handleDelete">刪除</button>
      </template>
    </AccessibleModal>
  </main>
</template>

<style scoped>
.nav-row { display: flex; align-items: center; justify-content: space-between; height: 60px; }
.nav-btn { width: 44px; height: 44px; border: 0; border-radius: 50%; display: grid; place-items: center; background: var(--color-bg-primary); color: var(--color-text-primary); box-shadow: var(--shadow-sm); text-decoration: none; cursor: pointer; }
.nav-btn--accent { background: var(--color-accent-fill); color: #fff; box-shadow: var(--shadow-accent); }
.lede { margin: 4px 0 20px; color: var(--color-text-secondary); font-size: var(--fs-body); }
.seg-full { display: flex; width: 100%; margin-bottom: 20px; }
.seg-full button { flex: 1; min-width: 0; height: 38px; }
.charts { display: flex; flex-direction: column; gap: 12px; }
.mini-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.sec { margin-top: 28px; }
.sec-title { font-size: var(--fs-title-2); font-weight: 600; margin: 0 4px 8px; }
.hist-row { align-items: flex-start; padding: 14px 8px 14px 16px; gap: 8px; }
.hist-date { font-weight: 600; }
.hist-vals { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin-top: 6px; }
.hist-vals div { display: flex; flex-direction: column; }
.hist-vals b { font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
.hist-vals span { font-size: 12px; color: var(--color-text-secondary); }
.hist-del { width: 44px; height: 44px; border: 0; background: transparent; border-radius: 50%; display: grid; place-items: center; color: var(--color-text-secondary); flex-shrink: 0; margin-top: -8px; cursor: pointer; }
.loading-spinner { width: 32px; height: 32px; border: 3px solid var(--color-divider); border-top-color: var(--color-accent); border-radius: 50%; }
.confirm-text { margin: 0; color: var(--color-text-primary); }
/* Desktop: back button above, title left and primary action right on one row */
@media (min-width: 1024px) {
  .page--mobile { max-width: 1040px; }
  .hd { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 16px; padding-top: 26px; }
  .hd .nav-row { display: contents; }
  .hd .nav-btn:first-child { grid-row: 1; grid-column: 1; justify-self: start; margin-bottom: 12px; }
  .hd .nav-btn--accent { grid-row: 2 / 4; grid-column: 2; align-self: center; }
  .hd .large-title { grid-column: 1; }
  .hd .lede { grid-column: 1; margin-bottom: 20px; }
  .seg-full { width: 360px; }
  .charts { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: 16px; align-items: start; }
  .mini-grid { grid-template-columns: 1fr; gap: 16px; }
  .sec { margin-top: 32px; }
}
/* desktop: the add button carries its label, an icon-only circle is a phone pattern */
@media (min-width: 1024px) {
  .nav-btn--accent { width: auto; height: 44px; padding: 0 18px 0 14px; border-radius: var(--radius-full); display: inline-flex; align-items: center; gap: 6px; font-size: 15px; font-weight: 600; }
  .nav-btn--accent::after { content: attr(aria-label); }
}
</style>
