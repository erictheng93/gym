<script setup lang="ts">
import { CONTRACT_STATUS_LABELS, CONTRACT_PAYMENT_STATUS_LABELS, type MemberContract } from '~/composables/useMemberContracts'

definePageMeta({
  middleware: 'auth'
})

const { handleError } = useApiError()
const { contracts, isLoading, fetchContracts, downloadSignedPdf } = useMemberContracts()

const download = async (contract: MemberContract) => {
  try {
    await downloadSignedPdf(contract)
  } catch (error) {
    handleError(error, { fallbackMessage: '無法下載合約 PDF' })
  }
}

const loadContracts = async () => {
  try {
    await fetchContracts()
  } catch (error) {
    handleError(error, { fallbackMessage: '無法載入合約資料' })
  }
}

onMounted(() => {
  loadContracts()
})

const fmtDate = (dateStr: string | null) => {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '-'
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
}

const statusLabels = CONTRACT_STATUS_LABELS
const paymentLabels = CONTRACT_PAYMENT_STATUS_LABELS

const DAY_MS = 86_400_000
const now = Date.now()
const isLive = (c: MemberContract) => c.status === 'ACTIVE' || c.status === 'PAUSED'

// 有效合約優先；已到期／取消／轉讓排最後
const ordered = computed(() => [...contracts.value].sort((a, b) => Number(isLive(b)) - Number(isLive(a))))
const hero = computed(() => ordered.value.find(c => c.status === 'ACTIVE') ?? null)
const others = computed(() => ordered.value.filter(c => c !== hero.value))

// 計次套票過了這段期間仍能上課，只是不能退費
const periodLabel = (c: MemberContract) => c.planType === 'COUNT_BASED' ? '可退費期間' : '有效期間'
const daysLeft = (c: MemberContract) => Math.max(0, Math.ceil((Date.parse(c.endDate) - now) / DAY_MS))
const daysTotal = (c: MemberContract) => Math.max(0, Math.ceil((Date.parse(c.endDate) - Date.parse(c.startDate)) / DAY_MS))
// 環形比例；無總量時回傳 null（只顯示數字）
const ratio = (c: MemberContract) => {
  if (c.planType === 'COUNT_BASED') {
    return c.totalCounts ? Math.min(1, (c.remainingCounts ?? 0) / c.totalCounts) : null
  }
  const t = daysTotal(c)
  return t ? Math.min(1, daysLeft(c) / t) : null
}
const offset = (c: MemberContract, len: number) => len * (1 - (ratio(c) ?? 0))
const statusBadge = (c: MemberContract) =>
  c.status === 'ACTIVE' ? 'badge-success' : c.status === 'PAUSED' ? 'badge-warning' : ''
const paymentBadge = (c: MemberContract) =>
  ['PAID', 'SETTLED'].includes(c.displayPaymentStatus) ? 'badge-success' : c.displayPaymentStatus === 'PARTIAL' ? 'badge-warning' : 'badge-error'
</script>

<template>
  <div class="page--mobile contracts">
    <header class="hd rise">
      <h1 class="large-title">我的合約</h1>
      <NuxtLink to="/plans" class="btn btn-secondary btn-small">瀏覽方案</NuxtLink>
    </header>

    <div v-if="isLoading && contracts.length === 0" class="skeleton-stack" role="status" aria-label="載入中">
      <div class="skeleton" style="height: 220px; border-radius: 28px" />
      <div class="skeleton" style="height: 140px; border-radius: 24px" />
    </div>

    <div v-else-if="contracts.length === 0" class="card empty-state">
      <p>目前沒有合約記錄</p>
    </div>

    <div v-else class="cgrid" :class="{ 'cgrid--hero': hero, 'is-refreshing': isLoading }" :aria-busy="isLoading">
      <section v-if="hero" class="card card--hero hero rise" style="--i:1">
        <div class="hero__top">
          <h2 class="hero__plan">{{ hero.planName || '方案' }}</h2>
          <span class="badge badge--dot" :class="statusBadge(hero)">{{ statusLabels[hero.status] || hero.status }}</span>
        </div>
        <div class="hero__body">
          <div class="big-ring">
            <svg v-if="ratio(hero) !== null" class="ring" viewBox="0 0 128 128" aria-hidden="true">
              <circle class="ring-track" cx="64" cy="64" r="56" />
              <circle class="ring-fill" cx="64" cy="64" r="56" stroke-dasharray="351.9" :stroke-dashoffset="offset(hero, 351.9)" style="--len: 351.9" />
            </svg>
            <div class="c">
              <span class="display-number">{{ hero.planType === 'COUNT_BASED' ? (hero.remainingCounts ?? 0) : daysLeft(hero) }}</span>
              <small>{{ hero.planType === 'COUNT_BASED' ? '次剩餘' : '天剩餘' }}</small>
            </div>
          </div>
          <dl class="kv">
            <div><dt>合約編號</dt><dd class="mono">{{ hero.contractNo }}</dd></div>
            <div><dt>{{ periodLabel(hero) }}</dt><dd>{{ fmtDate(hero.startDate) }} ~ {{ fmtDate(hero.endDate) }}</dd></div>
            <div><dt>付款狀態</dt><dd><span class="badge" :class="paymentBadge(hero)">{{ paymentLabels[hero.displayPaymentStatus] || hero.displayPaymentStatus }}</span></dd></div>
          </dl>
        </div>
        <button v-if="hero.hasSignedPdf" type="button" class="btn btn-secondary" @click="download(hero)">下載簽署版 PDF</button>
        <p class="tip">如需暫停或恢復合約，請洽櫃檯協助。</p>
      </section>

      <div v-if="others.length" class="others">
        <div class="sec rise" style="--i:2">
          <h2>{{ hero ? '其他合約' : '合約' }}</h2><span class="footnote">{{ others.length }} 份</span>
        </div>
        <div class="cs">
          <article v-for="contract in others" :key="contract.id" class="card c2 rise">
            <div class="c2__top">
              <h3 class="c2__plan">{{ contract.planName || '方案' }}</h3>
              <span class="badge badge--dot" :class="statusBadge(contract)">{{ statusLabels[contract.status] || contract.status }}</span>
            </div>
            <div v-if="contract.planType === 'COUNT_BASED' && isLive(contract)" class="mini" :class="{ 'mini--paused': contract.status === 'PAUSED' }">
              <svg v-if="ratio(contract) !== null" class="ring" viewBox="0 0 56 56" aria-hidden="true">
                <circle class="ring-track" cx="28" cy="28" r="24" />
                <circle class="ring-fill" cx="28" cy="28" r="24" stroke-dasharray="150.8" :stroke-dashoffset="offset(contract, 150.8)" style="--len: 150.8" />
              </svg>
              <div><b>{{ contract.remainingCounts ?? 0 }} 次</b><span>剩餘次數</span></div>
            </div>
            <dl class="c2__grid">
              <div class="w"><dt>{{ periodLabel(contract) }}</dt><dd>{{ fmtDate(contract.startDate) }} ~ {{ fmtDate(contract.endDate) }}</dd></div>
              <div><dt>合約編號</dt><dd class="mono">{{ contract.contractNo }}</dd></div>
              <div><dt>付款狀態</dt><dd><span class="badge" :class="paymentBadge(contract)">{{ paymentLabels[contract.displayPaymentStatus] || contract.displayPaymentStatus }}</span></dd></div>
            </dl>
            <button v-if="contract.hasSignedPdf" type="button" class="btn btn-secondary" @click="download(contract)">下載簽署版 PDF</button>
            <p v-if="isLive(contract)" class="tip">如需暫停或恢復合約，請洽櫃檯協助。</p>
          </article>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hd { padding: 18px 0 16px; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.skeleton-stack { display: flex; flex-direction: column; gap: 12px; }
.empty-state { padding: 48px 24px; text-align: center; color: var(--color-text-secondary); }
.empty-state p { margin: 0; font-size: 15px; }

.hero { padding: 22px 20px 0; overflow: hidden; }
.hero__top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.hero__plan { font-size: 22px; font-weight: 700; line-height: 1.2; }
.hero__body { display: flex; align-items: center; gap: 20px; }
.big-ring { position: relative; width: 128px; height: 128px; flex: none; }
.big-ring svg.ring { --size: 128px; --stroke: 11px; width: 128px; height: 128px; transform: rotate(-90deg); }
.big-ring .ring-fill { stroke: var(--color-accent); }
.big-ring .c { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
.big-ring .display-number { font-size: 42px; }
.big-ring small { font-size: 12px; color: var(--color-text-secondary); margin-top: 2px; }
.kv { margin: 0; display: flex; flex-direction: column; gap: 12px; flex: 1; min-width: 0; }
.kv dt { font-size: 12px; color: var(--color-text-secondary); }
.kv dd { margin: 2px 0 0; font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
.mono { font-family: var(--font-mono); letter-spacing: 0.06em; font-size: 13px; overflow-wrap: anywhere; }
.tip {
  margin: 16px -20px 0; padding: 12px 20px; background: var(--color-bg-quaternary);
  font-size: 13px; line-height: 1.5; color: var(--color-text-secondary);
}
.sec { display: flex; align-items: baseline; justify-content: space-between; margin: 26px 0 12px; }
.sec h2 { font-size: 22px; font-weight: 600; }
.cs { display: flex; flex-direction: column; gap: 12px; }
.c2 { padding: 16px 16px 0; overflow: hidden; }
.c2__top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.c2__plan { font-size: 17px; font-weight: 600; }
.c2__grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 16px; margin: 14px 0 0; padding-bottom: 16px; }
.c2__grid div { min-width: 0; }
.c2__grid dt { font-size: 12px; color: var(--color-text-secondary); }
.c2__grid dd { margin: 2px 0 0; font-size: 14px; font-weight: 500; font-variant-numeric: tabular-nums; }
.c2__grid .w { grid-column: 1 / -1; }
.c2 .tip { margin: 0 -16px; padding: 10px 16px; }
.mini { display: flex; align-items: center; gap: 14px; padding: 12px 14px; margin-top: 14px; border-radius: 16px; background: var(--color-accent-light); }
.mini .ring { --size: 56px; --stroke: 7px; width: 56px; height: 56px; transform: rotate(-90deg); flex: none; }
.mini .ring-fill { stroke: var(--color-accent); }
.mini b { display: block; font-size: 22px; line-height: 1.1; font-weight: 700; font-variant-numeric: tabular-nums; }
.mini span { font-size: 13px; color: var(--color-text-secondary); }
.mini--paused { background: var(--color-warning-light); }
.mini--paused .ring-fill { stroke: var(--color-warning); }

@media (min-width: 1024px) {
  .page--mobile.contracts { max-width: 1120px; }
  .hd { padding: 26px 0 20px; }
  .cgrid { display: grid; gap: 16px; align-items: start; }
  .cgrid--hero { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); }
  .cgrid:not(.cgrid--hero) .cs { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); }
  .others .sec { margin-top: 4px; }
  .hero { padding: 28px 28px 0; }
  .hero .tip { margin: 16px -28px 0; padding: 12px 28px; }
}
</style>
