<script lang="ts">
const checkinDetailDateFormatter = new Intl.DateTimeFormat('zh-TW', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  weekday: 'long'
})

const checkinDetailTimeFormatter = new Intl.DateTimeFormat('zh-TW', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
})

const verificationLabels: Record<string, string> = {
  QR_CODE: 'QR Code 掃描',
  MANUAL: '人工驗證',
  CARD: '感應卡',
  BIOMETRIC: '生物辨識'
}

const verificationIcons: Record<string, string> = {
  QR_CODE: 'qr',
  MANUAL: 'user',
  CARD: 'barcode',
  BIOMETRIC: 'user'
}

const typeLabels: Record<string, string> = {
  ENTRY: '入場',
  CLASS: '課程',
  FACILITY: '設施'
}
</script>

<script setup lang="ts">
import type { CheckInDetail } from '~/composables/useCheckIns'

definePageMeta({
  middleware: 'auth'
})

const route = useRoute()
const router = useRouter()
const { fetchCheckIn } = useCheckIns()
const { member } = useMemberAuth()

const checkin = ref<CheckInDetail | null>(null)
const isLoading = ref(true)
const error = ref<string | null>(null)

const loadCheckin = async () => {
  if (!member.value) return

  isLoading.value = true
  error.value = null

  try {
    // The backend only returns the member's own records (404 otherwise).
    const result = await fetchCheckIn(route.params.id as string)
    if (!result) {
      error.value = '無法載入入場記錄'
    } else {
      checkin.value = result
    }
  } finally {
    isLoading.value = false
  }
}

onMounted(() => {
  loadCheckin()
})

const formatDateTime = (dateStr: string) => {
  const date = new Date(dateStr)
  return {
    date: checkinDetailDateFormatter.format(date),
    time: checkinDetailTimeFormatter.format(date)
  }
}

const goBack = () => {
  router.push('/profile/checkins')
}
</script>

<template>
  <div class="page--mobile">
    <div class="nav-row">
      <button class="nav-btn" aria-label="返回" @click="goBack">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6" /></svg>
      </button>
    </div>
    <h1 class="large-title">入場詳情</h1>

    <div v-if="isLoading" class="loading">
      <p>載入中...</p>
    </div>

    <div v-else-if="error" class="empty-state">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <line x1="15" y1="9" x2="9" y2="15" />
        <line x1="9" y1="9" x2="15" y2="15" />
      </svg>
      <p>{{ error }}</p>
      <button class="btn btn-primary" @click="goBack">返回列表</button>
    </div>

    <template v-else-if="checkin">
      <section class="card card--ink pass rise" style="--i: 0">
        <div class="pass__top">
          <span class="eyebrow">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
              <polyline points="10 17 15 12 10 7" />
              <line x1="15" y1="12" x2="3" y2="12" />
            </svg>
            入場證
          </span>
          <span class="badge badge-tag">{{ typeLabels[checkin.checkInType] || checkin.checkInType }}</span>
        </div>
        <div>
          <div class="display-number">{{ formatDateTime(checkin.checkInTime).time }}</div>
          <div class="pass__date">{{ formatDateTime(checkin.checkInTime).date }}</div>
        </div>
        <div class="pass__foot">
          <span class="pass__branch">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
              <circle cx="12" cy="10" r="3" />
            </svg>
            {{ checkin.branch.name || '未知分店' }}
          </span>
          <span v-if="checkin.isCrossBranch" class="badge badge-warning">跨店入場</span>
        </div>
      </section>

      <div class="sec-t"><h2>分店資訊</h2></div>
      <div class="card rise" style="--i: 1">
        <div class="kv">
          <span class="kv__k">分店名稱</span>
          <span class="kv__v">{{ checkin.branch.name || '未知分店' }}</span>
        </div>
        <div v-if="checkin.branch.address" class="kv">
          <span class="kv__k">地址</span>
          <span class="kv__v">{{ checkin.branch.address }}</span>
        </div>
        <div v-if="checkin.branch.phone" class="kv">
          <span class="kv__k">電話</span>
          <span class="kv__v"><a :href="`tel:${checkin.branch.phone}`">{{ checkin.branch.phone }}</a></span>
        </div>
      </div>

      <div class="sec-t"><h2>驗證資訊</h2></div>
      <div class="card rise" style="--i: 2">
        <div class="kv">
          <span class="kv__k">驗證方式</span>
          <span class="kv__v">
            <span class="badge badge-accent">
              <svg v-if="verificationIcons[checkin.checkInMethod || ''] === 'qr'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" />
                <rect x="14" y="3" width="7" height="7" />
                <rect x="3" y="14" width="7" height="7" />
                <rect x="14" y="14" width="3" height="3" />
                <rect x="18" y="14" width="3" height="3" />
                <rect x="14" y="18" width="3" height="3" />
                <rect x="18" y="18" width="3" height="3" />
              </svg>
              <svg v-else-if="verificationIcons[checkin.checkInMethod || ''] === 'barcode'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 5v14" />
                <path d="M8 5v14" />
                <path d="M12 5v14" />
                <path d="M17 5v14" />
                <path d="M21 5v14" />
              </svg>
              <svg v-else-if="verificationIcons[checkin.checkInMethod || ''] === 'user'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
              <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                <polyline points="22 4 12 14.01 9 11.01" />
              </svg>
              {{ verificationLabels[checkin.checkInMethod || ''] || checkin.checkInMethod || '未知' }}
            </span>
          </span>
        </div>
      </div>

      <template v-if="checkin.contract">
        <div class="sec-t"><h2>使用合約</h2></div>
        <div class="card rise" style="--i: 3">
          <div class="kv">
            <span class="kv__k">合約編號</span>
            <span class="kv__v">{{ checkin.contract.contractNo }}</span>
          </div>
          <div v-if="checkin.contract.planName" class="kv">
            <span class="kv__k">方案名稱</span>
            <span class="kv__v">{{ checkin.contract.planName }}</span>
          </div>
          <div class="kv">
            <span class="kv__k">合約類型</span>
            <span class="kv__v">
              <span class="badge badge-purple">{{ checkin.contract.planType === 'TIME_BASED' ? '期限制' : '計次制' }}</span>
            </span>
          </div>
          <div v-if="checkin.contract.planType === 'COUNT_BASED'" class="kv">
            <span class="kv__k">剩餘次數</span>
            <span class="kv__v kv__v--hl">{{ checkin.contract.remainingCounts ?? '-' }} 次</span>
          </div>
        </div>

        <NuxtLink to="/contracts" class="btn btn-secondary btn-large btn-block view-contract">
          查看合約詳情
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg>
        </NuxtLink>
      </template>
    </template>
  </div>
</template>

<style scoped>
.nav-row { display: flex; align-items: center; height: 60px; }
.nav-btn {
  width: 44px; height: 44px; border-radius: 50%; border: 0; display: grid; place-items: center;
  background: var(--color-bg-primary); color: var(--color-text-primary);
  box-shadow: var(--shadow-sm); cursor: pointer;
}
.nav-btn:active { transform: scale(0.92); }
.page--mobile > .large-title { margin: 0 0 16px; }
.loading { display: flex; justify-content: center; padding: 48px; color: var(--color-text-secondary); }
.pass { display: flex; flex-direction: column; gap: 18px; }
.pass__top { display: flex; align-items: center; justify-content: space-between; }
.pass .eyebrow { display: flex; align-items: center; gap: 6px; }
.pass .display-number { font-size: 72px; margin-top: 2px; }
.pass__date { font-size: var(--fs-body); color: rgba(245, 245, 247, 0.72); margin-top: 8px; }
.pass__foot {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding-top: 16px; border-top: 1px dashed rgba(255, 255, 255, 0.2);
}
.pass__branch { display: flex; align-items: center; gap: 8px; font-weight: 600; min-width: 0; }
.pass .badge-warning { background: rgba(255, 159, 10, 0.2); color: #ffb340; }
.pass .badge-tag { background: rgba(10, 132, 255, 0.24); color: #64b5ff; }
.sec-t { display: flex; align-items: center; gap: 10px; margin: 28px 4px 12px; }
.sec-t h2 { font-size: var(--fs-title-3); font-weight: 600; }
.kv {
  display: flex; justify-content: space-between; align-items: center; gap: 16px;
  min-height: 52px; padding: 12px 16px; position: relative;
}
.kv + .kv::before {
  content: ''; position: absolute; top: 0; left: 16px; right: 0; height: 1px; background: var(--color-divider);
}
.kv__k { font-size: var(--fs-callout); color: var(--color-text-secondary); flex-shrink: 0; }
.kv__v { font-size: var(--fs-callout); font-weight: 500; text-align: right; min-width: 0; overflow-wrap: anywhere; }
.kv__v a { color: var(--color-accent); text-decoration: none; }
.kv__v .badge { height: 26px; padding: 0 11px; font-size: 13px; }
.kv__v--hl { color: var(--color-accent); font-weight: 700; font-family: var(--font-display); font-size: 17px; }
.view-contract { margin-top: 12px; }
</style>
