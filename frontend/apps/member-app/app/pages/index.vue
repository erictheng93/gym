<script lang="ts">
const todayDateFormatter = new Intl.DateTimeFormat('zh-TW', { month: 'long', day: 'numeric', weekday: 'long' })
const nextDayDateFormatter = new Intl.DateTimeFormat('zh-TW', { month: 'numeric', day: 'numeric', weekday: 'short' })
const endDateFormatter = new Intl.DateTimeFormat('zh-TW')
</script>

<script setup lang="ts">
import QRCode from 'qrcode'
import { useSessionFetch } from '../composables/useSessionFetch'
import { bookingEndTime, byStart, toBooking, type ApiBooking, type Booking } from '~/composables/useBookings'
import { ptInvitePath } from '../utils/ptInvite'
import { toPtBooking, useMemberPt, type PtInvitation } from '../composables/useMemberPt'

definePageMeta({
  middleware: 'auth'
})

const { member, getAuthHeader } = useMemberAuth()
const toast = useToast()
const pt = useMemberPt()
const sessionFetch = useSessionFetch()
const { getPendingRequests } = useOfflineSync()
const apiUrl = useRuntimeConfig().public.apiBaseUrl
const { contracts, fetchContracts } = useMemberContracts()
const { token: qrToken, expiresAt: qrExpiry, status: qrStatus, refresh: refreshQr, start: startQr, stop: stopQr } = useCheckInQr()

const qrCodeDataUrl = ref('')
const now = ref(Date.now())
const timeRemaining = computed(() => qrExpiry.value
  ? Math.min(30, Math.max(0, Math.ceil((qrExpiry.value.getTime() - now.value) / 1000)))
  : 0)
const nextBooking = ref<Booking | null>(null)
const bookingError = ref(false)

const invitations = ref<PtInvitation[]>([])
let inviteRequest = 0
async function loadInvites() {
  const owner = member.value?.id
  if (!owner || document.visibilityState === 'hidden') return
  const request = ++inviteRequest
  const rows = await pt.invites().catch(() => [])
  if (request === inviteRequest && owner === member.value?.id) invitations.value = rows
}

async function loadNextBooking() {
  const owner = member.value?.id
  if (!owner) return
  // A cancellation that waits to sync is already cancelled for the member
  const queued = await getPendingRequests().catch(() => [])
  const cancelled = new Set(queued.filter(r => r.type === 'booking' && r.method === 'DELETE').map(r => r.optimisticId))
  const [group, personal] = await Promise.allSettled([
    sessionFetch<{ data: { bookings: ApiBooking[] } }>(
      `${apiUrl}/api/member/bookings?upcoming=true&status=CONFIRMED&order=asc&limit=${Math.min(100, cancelled.size + 1)}`,
      { headers: getAuthHeader() }
    ),
    pt.sessions()
  ])
  if (member.value?.id !== owner) return
  bookingError.value = group.status === 'rejected' || personal.status === 'rejected'
  const bookings = group.status === 'fulfilled' ? group.value.data.bookings.filter(b => !cancelled.has(b.id)).map(b => toBooking(b, owner)) : []
  if (personal.status === 'fulfilled') {
    for (const session of personal.value) {
      if (session.status !== 'BOOKED') continue
      const booking = toPtBooking(session, owner)
      if (bookingEndTime(booking) > Date.now()) bookings.push(booking)
    }
  }
  nextBooking.value = bookings.sort(byStart)[0] ?? null
}

// Pull-to-refresh
const isPulling = ref(false)
const pullDistance = ref(0)
const isRefreshing = ref(false)
const startTouchY = ref(0)
const PULL_THRESHOLD = 80

// 入場 QR Code = 後端簽發、30 秒有效的 token（離線時無法產生）
watch(qrToken, async (value) => {
  if (!value) {
    qrCodeDataUrl.value = ''
    return
  }
  try {
    const image = await QRCode.toDataURL(value, {
      width: 280,
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' }
    })
    if (qrToken.value === value) qrCodeDataUrl.value = image
  } catch (error) {
    if (qrToken.value !== value) return
    console.error('QR Code generation failed:', error)
    qrCodeDataUrl.value = ''
    toast.error('無法產生入場 QR Code')
  }
})

// Pull-to-refresh handlers
const handleTouchStart = (e: TouchEvent) => {
  const touch = e.touches[0]
  if (!touch) return

  if (window.scrollY === 0 && !isRefreshing.value) {
    isPulling.value = true
    startTouchY.value = touch.clientY
  }
}

const handleTouchMove = (e: TouchEvent) => {
  if (!isPulling.value || isRefreshing.value) return

  const touch = e.touches[0]
  if (!touch) return

  const delta = touch.clientY - startTouchY.value
  pullDistance.value = Math.max(0, Math.min(delta, 120))
}

const handleTouchEnd = async () => {
  if (!isPulling.value) return

  try {
    if (pullDistance.value >= PULL_THRESHOLD) {
      isRefreshing.value = true
      await Promise.all([refreshQr(), loadNextBooking(), loadInvites()])
      if (!bookingError.value && qrStatus.value === 'ready') toast.success('已更新')
    }
  } finally {
    isPulling.value = false
    pullDistance.value = 0
    isRefreshing.value = false
  }
}

let timer: ReturnType<typeof setInterval> | undefined

// 初始化
onMounted(() => {
  // 取得 token，頁面可見時每 25 秒自動更新
  startQr()

  // 每秒更新倒數
  loadNextBooking()
  void loadInvites()
  document.addEventListener('visibilitychange', loadInvites)
  fetchContracts().catch(() => {})
  timer = setInterval(() => { now.value = Date.now() }, 1000)
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', loadInvites)
  clearInterval(timer)
  stopQr()
})

// 格式化時間顯示 (分:秒)
const formatTime = (seconds: number) => {
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  if (mins > 0) {
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }
  return `${secs}秒`
}

const DAY_MS = 86_400_000
const RING_LEN = 339.3

const today = todayDateFormatter.format(new Date())

const nextStart = computed(() => {
  const b = nextBooking.value
  if (!b?.session_date) return NaN
  return Date.parse(`${b.session_date.slice(0, 10)}T${b.start_time}+08:00`)
})

const startsIn = computed(() => {
  const diff = nextStart.value - now.value
  if (!Number.isFinite(diff)) return ''
  if (diff <= 0) return '進行中'
  const mins = Math.ceil(diff / 60_000)
  if (mins >= 1440) return `${Math.floor(mins / 1440)} 天後`
  const h = Math.floor(mins / 60)
  return h > 0 ? `${h} 小時 ${mins % 60} 分後` : `${mins} 分後`
})

const nextDayLabel = computed(() => {
  const d = nextBooking.value?.session_date
  if (!d) return ''
  const t = new Date(`${d.slice(0, 10)}T00:00:00+08:00`)
  return nextDayDateFormatter.format(t)
})

const timeRange = computed(() => {
  const s = nextBooking.value
  return s ? `${s.start_time?.slice(0, 5)} – ${s.end_time?.slice(0, 5)}` : ''
})

// 會籍環：TIME_BASED = 剩餘天數 / 總天數；COUNT_BASED = 剩餘次數（有 totalCounts 才畫環，§8）
const membership = computed(() => {
  const c = member.value?.activeContract
  if (!c) return null
  const planName = c.plan?.name || '會籍'
  if (c.plan?.plan_type === 'COUNT_BASED') {
    const remaining = c.remaining_counts ?? 0
    const total = contracts.value.find(x => x.id === c.id)?.totalCounts
    return { planName, value: remaining, unit: '次剩餘', ratio: total ? Math.min(1, remaining / total) : null, endDate: c.end_date }
  }
  if (!c.end_date) return { planName, value: null, unit: '', ratio: null, endDate: null }
  const end = Date.parse(c.end_date)
  const start = Date.parse(c.start_date)
  const left = Math.max(0, Math.ceil((end - now.value) / DAY_MS))
  const total = end - start > 0 ? Math.ceil((end - start) / DAY_MS) : 0
  return { planName, value: left, unit: '天剩餘', ratio: total ? Math.min(1, left / total) : null, endDate: c.end_date }
})

// 有效會員標籤需同時有進行中的合約；未啟用為中性灰
const statusBadge = computed(() => {
  const status = member.value?.member_status
  if (status === 'INACTIVE') return { label: '未啟用', class: '' }
  if (status !== 'ACTIVE') return { label: '已到期', class: 'badge-error' }
  return member.value?.activeContract
    ? { label: '有效會員', class: 'badge-success' }
    : { label: '無有效合約', class: 'badge-warning' }
})

const ringOffset = computed(() => RING_LEN * (1 - (membership.value?.ratio ?? 0)))
const endDateText = computed(() => membership.value?.endDate
  ? endDateFormatter.format(new Date(membership.value.endDate))
  : '-')
</script>

<template>
  <div
    class="page--mobile home"
    @touchstart="handleTouchStart"
    @touchmove="handleTouchMove"
    @touchend="handleTouchEnd"
  >
    <!-- Pull-to-refresh indicator -->
    <div
      class="pull-indicator"
      :class="{ visible: isPulling || isRefreshing }"
      :style="{ transform: `translateY(${pullDistance - 40}px)` }"
    >
      <div class="pull-spinner" :class="{ spinning: isRefreshing }" />
    </div>

    <header class="hd rise">
      <div>
        <p class="eyebrow">{{ today }} · {{ member?.branch_name || '健身房' }}</p>
        <h1 class="large-title">{{ member?.full_name || '會員' }}，您好</h1>
      </div>
      <div class="hd__actions">
        <ClientOnly><ThemeToggle class="hd__theme" /></ClientOnly>
        <span class="avatar avatar--lavender" aria-hidden="true">{{ (member?.full_name || '會').slice(0, 1) }}</span>
      </div>
    </header>

    <NuxtLink v-for="invite in invitations" :key="invite.groupId" :to="ptInvitePath(invite.groupId)" class="card invite">
      <div>
        <strong>小班課邀請 · {{ invite.coachName }}</strong>
        <p>{{ invite.sessionDate }} · {{ invite.startTime.slice(0, 5) }}</p>
      </div>
      <span>查看邀請</span>
    </NuxtLink>

    <PushPermissionBanner />

    <div class="home-grid">
      <!-- 入場證：下一堂課 + QR Code -->
      <section class="card--ink pass rise" style="--i:2" aria-labelledby="qr-section-title" aria-describedby="qr-section-desc">
        <h2 id="qr-section-title" class="sr-only">入場 QR Code</h2>
        <p id="qr-section-desc" class="sr-only">
          掃描此 QR Code 進入健身房，每 30 秒自動更新，剩餘 {{ formatTime(timeRemaining) }}
        </p>

        <div class="pass__top">
          <p v-if="bookingError" role="status">部分預約無法載入，請下拉重新整理。</p>
          <template v-if="nextBooking">
            <div class="pass__eyebrow">
              <span class="live">下一堂 · {{ nextDayLabel }}</span>
              <span v-if="startsIn" class="chip-in">{{ startsIn }}</span>
            </div>
            <p class="pass__title" data-testid="next-booking-name">{{ nextBooking.class_name || '課程' }}</p>
            <div class="pass__time">{{ timeRange }}</div>
            <div class="pass__meta">
              <span v-if="nextBooking.instructor_name">{{ nextBooking.instructor_name }} 教練</span>
              <span v-if="nextBooking.room">{{ nextBooking.room }}</span>
            </div>
          </template>
          <template v-else>
            <div class="pass__eyebrow"><span class="live">今天</span></div>
            <p v-if="!bookingError" class="pass__title">今天沒有預約</p>
            <NuxtLink to="/bookings" class="rf rf--inline">預約課程</NuxtLink>
          </template>
        </div>

        <div class="tear" aria-hidden="true" />

        <div class="pass__bottom">
          <div class="qrbox">
            <img
              v-if="qrStatus === 'ready' && qrCodeDataUrl"
              :src="qrCodeDataUrl"
              :alt="`入場 QR Code，會員編號 ${member?.member_code ?? ''}`"
              class="qr-image"
            />
            <div v-else class="qr-loading" role="status" aria-live="polite">
              <p v-if="qrStatus === 'offline'" class="qr-unavailable">請連線後顯示入場碼</p>
              <p v-else-if="qrStatus === 'expired'" class="qr-unavailable">入場碼已過期，請重新整理</p>
              <p v-else-if="qrStatus === 'inactive'" class="qr-unavailable">會籍尚未啟用，請洽櫃檯</p>
              <p v-else-if="qrStatus === 'error'" class="qr-unavailable">暫時無法取得入場碼，請稍後重試</p>
              <div v-else class="qr-loading-spinner" />
            </div>
          </div>

          <div class="pass__side">
            <div>
              <div class="code-l">會員編號</div>
              <div class="code-v" aria-label="會員編號">{{ member?.member_code }}</div>
            </div>
            <div class="count" role="timer" :aria-label="`剩餘 ${timeRemaining} 秒`" aria-live="off">
              <span class="cring">
                <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
                  <circle class="t" cx="22" cy="22" r="18" />
                  <circle class="f" cx="22" cy="22" r="18" :style="{ strokeDashoffset: 113.1 * (1 - Math.min(1, timeRemaining / 30)) }" />
                </svg>
                <b>{{ timeRemaining }}</b>
              </span>
              <small>每 30 秒<br>自動更新</small>
            </div>
            <button class="rf" type="button" aria-label="立即刷新 QR Code" @click="refreshQr">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M23 4v6h-6M1 20v-6h6" />
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
              </svg>
              重新整理
            </button>
          </div>
        </div>
      </section>

      <!-- 會籍狀態 -->
      <NuxtLink to="/contracts" class="card card-pad mem card-interactive rise" style="--i:3" aria-labelledby="status-section-title">
        <div class="mem__top">
          <span id="status-section-title" class="eyebrow">會籍狀態</span>
          <span class="mem__status">
            <span
              class="badge badge--dot"
              :class="statusBadge.class"
            >{{ statusBadge.label }}</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
          </span>
        </div>
        <div v-if="membership" class="mem__body">
          <div class="big-ring">
            <svg v-if="membership.ratio !== null" class="ring" viewBox="0 0 124 124" aria-hidden="true">
              <circle class="ring-track" cx="62" cy="62" r="54" />
              <circle class="ring-fill" cx="62" cy="62" r="54" :stroke-dasharray="RING_LEN" :stroke-dashoffset="ringOffset" :style="{ '--len': RING_LEN }" />
            </svg>
            <div class="c">
              <span class="display-number">{{ membership.value ?? '-' }}</span>
              <small>{{ membership.unit }}</small>
            </div>
          </div>
          <dl class="mem__info">
            <div><dt>合約資訊</dt><dd>{{ membership.planName }}</dd></div>
            <div><dt>{{ member?.activeContract?.plan?.plan_type === 'COUNT_BASED' ? '可退費至' : '到期日' }}</dt><dd class="num">{{ endDateText }}</dd></div>
          </dl>
        </div>
        <p v-else class="mem__empty">無有效合約</p>
      </NuxtLink>

      <!-- 快速操作 -->
      <section class="quick">
        <h2 class="section-title">快速操作</h2>
        <nav class="acts" aria-label="快速操作">
          <NuxtLink to="/bookings" class="act card-interactive rise" style="--i:4">
            <span class="act__icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>
            </span>
            預約課程
          </NuxtLink>
          <NuxtLink to="/contracts" class="act card-interactive rise" style="--i:5">
            <span class="act__icon act__icon--lav" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M16 13H8M16 17H8" /></svg>
            </span>
            我的合約
          </NuxtLink>
          <NuxtLink to="/fitness" class="act card-interactive rise" style="--i:6">
            <span class="act__icon act__icon--mint" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></svg>
            </span>
            健身追蹤
          </NuxtLink>
        </nav>
      </section>
    </div>
  </div>
</template>

<style scoped>
.invite { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 16px; margin-bottom: 12px; color: var(--color-text-primary); text-decoration: none; overflow-wrap: anywhere; }
.invite p { color: var(--color-text-secondary); font-size: 14px; }
.invite span { color: var(--color-accent); font-weight: 600; }
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.page--mobile { position: relative; padding-top: 0; }

/* Pull-to-refresh */
.pull-indicator {
  position: absolute;
  top: 0;
  left: 50%;
  transform: translateX(-50%) translateY(-40px);
  z-index: 10;
  opacity: 0;
  transition: opacity 0.2s ease;
}
.pull-indicator.visible { opacity: 1; }
.pull-spinner {
  width: 24px;
  height: 24px;
  border: 2px solid var(--color-border);
  border-top-color: var(--color-accent);
  border-radius: 50%;
}
.pull-spinner.spinning { animation: spin 0.8s linear infinite; }

.hd { display: flex; align-items: flex-end; justify-content: space-between; padding: 18px 0 16px; }
.hd .large-title { margin-top: 4px; }
.hd .avatar { width: 44px; height: 44px; font-size: 17px; }
.hd__actions { display: flex; align-items: center; gap: 10px; }
.hd__theme { width: 44px; height: 44px; background: var(--color-bg-primary); box-shadow: var(--shadow-sm); }
.home-grid { display: grid; gap: var(--card-gap); }

/* 入場證 */
.pass { padding: 0; overflow: hidden; position: relative; border-radius: 28px; }
.pass__top { padding: 22px; }
.pass__eyebrow { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.live {
  display: inline-flex; align-items: center; gap: 8px;
  font-size: 12px; font-weight: 600; letter-spacing: 0.06em;
  color: rgba(245, 245, 247, 0.78);
}
.live::before {
  content: ''; width: 8px; height: 8px; border-radius: 50%;
  background: var(--color-success); box-shadow: 0 0 0 4px rgba(52, 199, 89, 0.2);
}
.chip-in {
  display: inline-flex; align-items: center; height: 26px; padding: 0 10px;
  border-radius: var(--radius-full); background: rgba(255, 255, 255, 0.12);
  font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums;
}
.pass__title { font-size: 30px; line-height: 1.15; font-weight: 700; letter-spacing: -0.01em; margin: 14px 0 6px; color: #fff; }
.pass__time { font-size: 15px; color: rgba(245, 245, 247, 0.82); font-variant-numeric: tabular-nums; }
.pass__meta { display: flex; gap: 16px; flex-wrap: wrap; margin-top: 14px; font-size: 14px; color: rgba(245, 245, 247, 0.78); }
.tear { position: relative; margin: 0 22px; border-top: 2px dashed rgba(255, 255, 255, 0.2); }
.tear::before, .tear::after {
  content: ''; position: absolute; top: -13px; width: 24px; height: 24px;
  border-radius: 50%; background: var(--color-bg-secondary);
}
.tear::before { left: -34px; }
.tear::after { right: -34px; }
.pass__bottom { display: flex; align-items: center; gap: 18px; padding: 22px; }
.qrbox {
  flex: none; width: 156px; height: 156px; padding: 8px; border-radius: 20px;
  background: #fff; /* QR 必須白底黑碼 */ box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
}
.qr-image { display: block; width: 140px; height: 140px; border-radius: 10px; }
.qr-loading { width: 140px; height: 140px; display: flex; align-items: center; justify-content: center; }
.qr-unavailable { margin: 0; padding: 0 8px; text-align: center; font-size: 13px; font-weight: 500; line-height: 1.5; color: #48484a; }
.qr-loading-spinner {
  width: 32px; height: 32px; border: 3px solid #e5e5ea; border-top-color: var(--color-accent);
  border-radius: 50%; animation: spin 0.8s linear infinite;
}
.pass__side { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.code-l { font-size: 12px; font-weight: 600; letter-spacing: 0.06em; color: rgba(245, 245, 247, 0.66); }
.code-v { font: 600 17px/1.2 var(--font-mono); letter-spacing: 0.04em; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.count { display: flex; align-items: center; gap: 10px; }
.cring { position: relative; width: 44px; height: 44px; flex: none; }
.cring svg { transform: rotate(-90deg); }
.cring circle { fill: none; stroke-width: 4; stroke-linecap: round; }
.cring .t { stroke: rgba(255, 255, 255, 0.16); }
.cring .f { stroke: var(--color-accent); stroke-dasharray: 113.1; transition: stroke-dashoffset 1s linear; }
.cring b { position: absolute; inset: 0; display: grid; place-items: center; font-size: 14px; font-variant-numeric: tabular-nums; }
.count small { font-size: 12px; line-height: 1.35; color: rgba(245, 245, 247, 0.7); }
.rf {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 44px; padding: 0 16px; border: 0; border-radius: var(--radius-full);
  background: rgba(255, 255, 255, 0.14); color: #fff; font: 600 14px/1 var(--font-body);
  text-decoration: none; cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.rf:active { background: rgba(255, 255, 255, 0.22); }
.rf--inline { margin-top: 14px; }

/* 會籍環 */
.mem { display: block; color: inherit; text-decoration: none; }
.mem__top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.mem__status { display: inline-flex; align-items: center; gap: 4px; color: var(--color-text-secondary); }
.mem__body { display: flex; align-items: center; gap: 20px; }
.mem__empty { margin: 0; font-size: 15px; color: var(--color-text-secondary); }
.big-ring { position: relative; width: 124px; height: 124px; flex: none; }
.big-ring svg.ring { --size: 124px; --stroke: 11px; width: 124px; height: 124px; transform: rotate(-90deg); }
.big-ring .ring-fill { stroke: var(--color-accent); }
.big-ring .c { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
.big-ring .display-number { font-size: 40px; }
.big-ring .c small { font-size: 12px; color: var(--color-text-secondary); margin-top: 2px; }
.mem__info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; margin: 0; }
.mem__info dt { font-size: 12px; color: var(--color-text-secondary); }
.mem__info dd { margin: 2px 0 0; font-size: 16px; font-weight: 600; }

/* 快速操作：三格 Bento 磚 */
.section-title { font-size: 20px; font-weight: 600; margin: 8px 0 12px; }
.acts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.act {
  display: flex; flex-direction: column; align-items: flex-start; justify-content: space-between; gap: 18px;
  min-height: 108px; padding: 16px;
  border-radius: 20px; background: var(--color-bg-primary); box-shadow: var(--shadow-sm);
  text-decoration: none; color: var(--color-text-primary); font-size: 15px; font-weight: 600;
}
.act__icon {
  width: 40px; height: 40px; border-radius: 13px; display: grid; place-items: center; flex: none;
  background: var(--pastel-sky); color: var(--pastel-sky-ink);
}
.act__icon--lav { background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.act__icon--mint { background: var(--pastel-mint); color: var(--pastel-mint-ink); }

/* Desktop: two-column bento, entry pass on the left */
@media (min-width: 768px) {
  .hd__theme { display: none; } /* the sidebar carries the toggle */
}
@media (min-width: 1024px) {
  .page--mobile.home { max-width: 1120px; }
  .hd { padding: 26px 0 20px; }
  .home-grid { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); grid-template-rows: auto 1fr; align-items: start; }
  .pass { grid-row: span 2; }
  .pass__top { padding: 32px 32px 28px; }
  .pass__title { font-size: 38px; }
  .tear { margin: 0 32px; }
  .tear::before { left: -44px; }
  .tear::after { right: -44px; }
  .pass__bottom { gap: 28px; padding: 28px 32px 32px; }
  .qrbox { width: 216px; height: 216px; }
  .qr-image, .qr-loading { width: 200px; height: 200px; }
  .pass__side { gap: 16px; }
  .code-v { font-size: 22px; }
  .rf { align-self: flex-start; }
  .section-title { margin-top: 4px; }
}
</style>
