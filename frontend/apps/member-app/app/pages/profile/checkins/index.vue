<script lang="ts">
const checkinMonthDayFormatter = new Intl.DateTimeFormat('zh-TW', { month: 'short', day: 'numeric' })
const checkinTimeFormatter = new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit' })
const checkinWeekdayFormatter = new Intl.DateTimeFormat('zh-TW', { weekday: 'short' })
const checkinDateKeyFormatter = new Intl.DateTimeFormat('zh-TW')
</script>

<script setup lang="ts">
import type { CheckInListItem } from '~/composables/useCheckIns'
import { CHECKIN_METHOD_LABELS, CHECKIN_TYPE_LABELS } from '~/composables/useCheckIns'

definePageMeta({
  middleware: 'auth'
})

const { handleError } = useApiError()
const { checkIns: checkins, isLoading, hasMore, fetchCheckIns, loadMore } = useCheckIns()

const fetchCheckins = async () => {
  try {
    await fetchCheckIns()
  } catch (error) {
    handleError(error, { fallbackMessage: '無法載入入場紀錄' })
  }
}

const loadNextPage = async () => {
  try {
    await loadMore()
  } catch (error) {
    handleError(error, { fallbackMessage: '無法載入入場紀錄' })
  }
}

onMounted(() => {
  fetchCheckins()
})

const formatDateTime = (dateStr: string) => {
  const date = new Date(dateStr)
  return {
    date: checkinMonthDayFormatter.format(date),
    time: checkinTimeFormatter.format(date),
    weekday: checkinWeekdayFormatter.format(date),
  }
}

const verificationLabels = CHECKIN_METHOD_LABELS
const typeLabels = CHECKIN_TYPE_LABELS

// Group checkins by date
const groupedCheckins = computed(() => {
  const groups: Record<string, CheckInListItem[]> = {}

  checkins.value.forEach(checkin => {
    const dateKey = checkinDateKeyFormatter.format(new Date(checkin.checkInTime))
    if (!groups[dateKey]) {
      groups[dateKey] = []
    }
    groups[dateKey].push(checkin)
  })

  return Object.entries(groups).map(([date, items]) => {
    const d = new Date(items[0]!.checkInTime)
    const days = Math.round((startOfDay(new Date()) - startOfDay(d)) / 86400000)
    return {
      date,
      label: days === 0 ? '今天' : days === 1 ? '昨天' : checkinMonthDayFormatter.format(d),
      weekday: checkinWeekdayFormatter.format(d),
      items
    }
  })
})

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

const tileClass = (type: string) => (type === 'CLASS' ? 'tile--lav' : type === 'FACILITY' ? 'tile--mint' : 'tile--blue')
const badgeClass = (type: string) => (type === 'CLASS' ? 'badge-purple' : type === 'FACILITY' ? 'badge-success' : 'badge-accent')
</script>

<template>
  <div class="page--mobile">
    <div class="nav-row">
      <NuxtLink to="/profile" class="nav-btn" aria-label="返回">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="15 18 9 12 15 6" />
        </svg>
      </NuxtLink>
    </div>
    <h1 class="large-title">入場紀錄</h1>
    <p class="lede">你的每一次到場，都算數</p>

    <div v-if="isLoading && checkins.length === 0" class="loading">
      <p>載入中...</p>
    </div>

    <div v-else-if="checkins.length === 0" class="empty-state">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <polyline points="12 6 12 12 16 14" />
      </svg>
      <p>目前沒有入場紀錄</p>
    </div>

    <template v-else>
      <div class="groups">
        <div v-for="(group, gi) in groupedCheckins" :key="group.date">
          <div class="gh">
            <h2>{{ group.label }}</h2>
            <span>{{ group.date }} {{ group.weekday }}</span>
          </div>
          <div class="list rise" :style="{ '--i': gi }">
            <NuxtLink
              v-for="checkin in group.items"
              :key="checkin.id"
              :to="`/profile/checkins/${checkin.id}`"
              class="list-row list-row--interactive ci-row"
              style="--divider-inset: 68px"
            >
              <span class="tile" :class="tileClass(checkin.checkInType)">
                <svg v-if="checkin.checkInType === 'ENTRY'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                  <polyline points="10 17 15 12 10 7" />
                  <line x1="15" y1="12" x2="3" y2="12" />
                </svg>
                <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <polyline points="16 17 21 12 16 7" />
                  <line x1="21" y1="12" x2="9" y2="12" />
                </svg>
              </span>
              <span class="list-row__main">
                <span class="ci__t">
                  {{ formatDateTime(checkin.checkInTime).time }}
                  <span class="badge" :class="badgeClass(checkin.checkInType)">{{ typeLabels[checkin.checkInType] || checkin.checkInType }}</span>
                </span>
                <span class="list-row__sub ci__sub">
                  {{ checkin.branch.name || '未知分店' }}
                  <span v-if="checkin.isCrossBranch" class="badge badge-warning">跨店</span>
                  <template v-if="checkin.checkInMethod">
                    <span aria-hidden="true">·</span>
                    {{ verificationLabels[checkin.checkInMethod] || checkin.checkInMethod }}
                  </template>
                </span>
              </span>
              <span class="list-row__chevron">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </span>
            </NuxtLink>
          </div>
        </div>
      </div>

      <button
        v-if="hasMore"
        class="btn btn-tinted-gray btn-large btn-block load-more"
        :disabled="isLoading"
        @click="loadNextPage"
      >
        {{ isLoading ? '載入中...' : '載入更多' }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.nav-row { display: flex; align-items: center; height: 60px; }
.nav-btn {
  width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center;
  background: var(--color-bg-primary); color: var(--color-text-primary);
  box-shadow: var(--shadow-sm); text-decoration: none;
}
.nav-btn:active { transform: scale(0.92); }
.page--mobile > .large-title { margin: 0; }
.lede { margin: 4px 0 20px; color: var(--color-text-secondary); font-size: var(--fs-body); }
.loading { display: flex; justify-content: center; padding: 48px; color: var(--color-text-secondary); }
.gh { display: flex; align-items: baseline; gap: 8px; margin: 24px 4px 10px; }
.gh h2 { font-size: var(--fs-title-3); font-weight: 600; }
.gh span { font-size: var(--fs-footnote); color: var(--color-text-secondary); }
.tile { width: 40px; height: 40px; border-radius: 13px; display: grid; place-items: center; flex-shrink: 0; }
.tile--blue { background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.tile--lav { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.tile--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.ci-row { min-height: 68px; color: var(--color-text-primary); text-decoration: none; }
.ci__t {
  display: flex; align-items: center; gap: 8px; font-family: var(--font-display);
  font-size: 19px; font-weight: 700; letter-spacing: -0.01em; font-variant-numeric: tabular-nums;
}
.ci__sub { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 2px; }
.load-more { margin-top: 20px; }
@media (min-width: 1024px) {
  .page--mobile { max-width: 1040px; }
  .groups > div:nth-child(-n + 2) .gh { margin-top: 4px; }
  .groups { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 16px; align-items: start; }
}
</style>
