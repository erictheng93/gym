<script lang="ts">
const reportCategories = [
  { value: 'booking', label: '課程預約問題' },
  { value: 'contract', label: '合約相關問題' },
  { value: 'payment', label: '付款與退款' },
  { value: 'app', label: 'App 功能異常' },
  { value: 'facility', label: '設備與環境' },
  { value: 'service', label: '服務品質' },
  { value: 'other', label: '其他問題' },
]

const faqItems = [
  {
    question: '如何暫停合約？',
    answer: '合約暫停需由櫃台人員協助辦理，App 內目前無法自行申請。請洽櫃台或客服，告知預計暫停的起訖日期，暫停期間合約到期日會自動順延相同天數；若提前恢復使用，到期日會依實際暫停天數調整。'
  },
  {
    question: '入場 QR Code 無法使用怎麼辦？',
    answer: '請先確認：1. 您的合約狀態為有效 2. 網路連線正常 3. 螢幕亮度足夠。若仍無法使用，請至櫃台出示會員編號，由服務人員協助入場並排除問題。'
  },
  {
    question: '如何取消課程預約？',
    answer: '請至「課程預約」的「我的預約」取消已確認的預約或退出候補。取消不扣堂。'
  },
  {
    question: '如何轉讓合約給他人？',
    answer: '合約轉讓需至現場櫃台辦理，請攜帶雙方身份證件。轉讓時需支付 NT$500 行政手續費，且受讓人需通過會籍資格審查。部分促銷合約不適用轉讓。'
  },
  {
    question: '忘記密碼怎麼辦？',
    answer: '請在登入頁點選「忘記密碼？」，輸入註冊的 Email，系統會寄送密碼重設連結（1 小時內有效）。新密碼的長度以重設頁顯示的場館規則為準，並須包含大寫字母、小寫字母與數字。也可改用手機驗證碼登入；若收不到信件或手機號碼已變更，請攜帶身份證件至櫃台更新資料。'
  },
  {
    question: '如何申請退費？',
    answer: '依據消費者保護法，新購合約於 7 天內可申請無條件退費。超過 7 天的退費申請需扣除已使用天數費用及手續費。請至櫃台填寫退費申請表單。'
  },
  {
    question: '可以跨分店使用嗎？',
    answer: '視您的合約類型而定。單店會籍僅限該分店使用；多店會籍可於指定分店群組內使用；全館會籍則可於全台分店使用。詳情請查看您的合約內容。'
  }
]
</script>

<script setup lang="ts">
import { supportCategoryToIssueType } from '../../schemas/issue.schema'
import { isOpenAt } from '../../utils/opening-hours'

/**
 * 客服支援頁面
 * 提供聯絡方式、常見問題、問題回報功能
 */
definePageMeta({
  middleware: 'auth'
})

const toast = useToast()
const { member } = useMemberAuth()
const { createIssue } = useIssues()

// 目前顯示的 Tab
type Tab = 'contact' | 'faq' | 'report'
const activeTab = ref<Tab>('contact')

// 問題回報表單
interface ReportForm {
  category: string
  subject: string
  description: string
  attachScreenshot: boolean
}

const reportForm = reactive<ReportForm>({
  category: '',
  subject: '',
  description: '',
  attachScreenshot: false,
})

const isSubmitting = ref(false)
const submitSuccess = ref(false)
let submitSuccessTimer: ReturnType<typeof setTimeout> | null = null

onBeforeUnmount(() => {
  if (submitSuccessTimer) {
    clearTimeout(submitSuccessTimer)
    submitSuccessTimer = null
  }
})

const expandedFaq = ref<number | null>(null)

const { profile, fetchProfile } = useMemberProfile()
const loadState = ref<'loading' | 'ready' | 'error'>('loading')
const loadContacts = async () => {
  loadState.value = 'loading'
  try {
    await fetchProfile()
    loadState.value = 'ready'
  } catch {
    loadState.value = 'error'
  }
}
onMounted(loadContacts)

// Set by the gym in admin-web: phone and hours per branch, LINE and Email in 系統設定. Empty ones are not shown.
const contactOptions = computed(() => {
  const { branch, support } = profile.value ?? {}
  return [
    { icon: 'phone', label: '客服電話', value: branch?.phone, description: branch?.name, action: `tel:${branch?.phone}` },
    { icon: 'line', label: 'LINE 客服', value: support?.lineId, description: '', action: `https://line.me/R/ti/p/${encodeURIComponent(support?.lineId ?? '')}` },
    { icon: 'email', label: 'Email 客服', value: support?.email, description: '', action: `mailto:${support?.email}` },
  ].filter(contact => contact.value)
})
const hoursRows = computed(() => {
  const hours = profile.value?.branch?.openingHours
  return [['週一至週五', hours?.weekday], ['週六、週日', hours?.weekend], ['國定假日', hours?.holiday]]
    .filter(([, value]) => value).map(([label, value]) => ({ label, value: value!.replace('-', ' – ') }))
})
const isOpenNow = computed(() => isOpenAt(profile.value?.branch?.openingHours))

const toggleFaq = (index: number) => {
  expandedFaq.value = expandedFaq.value === index ? null : index
}

const handleContact = (action: string) => {
  window.open(action, '_blank')
}

// 提交問題回報
const submitReport = async () => {
  // 驗證
  if (!reportForm.category) {
    toast.error('請選擇問題類別')
    return
  }
  if (!reportForm.subject.trim()) {
    toast.error('請輸入問題標題')
    return
  }
  if (!reportForm.description.trim()) {
    toast.error('請描述您的問題')
    return
  }
  if (reportForm.description.trim().length < 10) {
    toast.error('請提供更詳細的問題描述（至少 10 字）')
    return
  }

  isSubmitting.value = true

  try {
    // 問題回報沿用「問題回報」(issues) 系統，與 /profile/issues 共用同一份資料
    const result = await createIssue({
      type: supportCategoryToIssueType(reportForm.category),
      title: reportForm.subject.trim(),
      content: reportForm.description.trim(),
    })

    if (!result.success) {
      toast.error(result.message || '提交失敗，請稍後再試')
      return
    }

    submitSuccess.value = true
    toast.success('問題已提交，我們會盡快處理')

    // 重置表單
    reportForm.category = ''
    reportForm.subject = ''
    reportForm.description = ''
    reportForm.attachScreenshot = false

    // 5 秒後隱藏成功訊息
    if (submitSuccessTimer) {
      clearTimeout(submitSuccessTimer)
    }
    submitSuccessTimer = setTimeout(() => {
      submitSuccess.value = false
      submitSuccessTimer = null
    }, 5000)
  } catch {
    toast.error('提交失敗，請稍後再試')
  } finally {
    isSubmitting.value = false
  }
}

// 字數計算
const descriptionLength = computed(() => reportForm.description.length)
</script>

<template>
  <main class="page--mobile">
    <div class="topbar">
      <NuxtLink to="/profile" class="icon-btn back-btn" aria-label="返回個人資料">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="15 18 9 12 15 6" />
        </svg>
      </NuxtLink>
    </div>
    <h1 class="ptitle">客服中心</h1>

    <section v-if="activeTab !== 'report'" class="card id">
      <span class="eyebrow">您的會員編號</span>
      <div class="code">{{ member?.member_code || '-' }}</div>
      <p>聯繫客服時請提供此編號</p>
    </section>

    <div class="segmented tabs" role="group" aria-label="客服中心分頁">
      <button type="button" :aria-pressed="activeTab === 'contact'" @click="activeTab = 'contact'">聯絡方式</button>
      <button type="button" :aria-pressed="activeTab === 'faq'" @click="activeTab = 'faq'">常見問題</button>
      <button type="button" :aria-pressed="activeTab === 'report'" @click="activeTab = 'report'">問題回報</button>
    </div>

    <!-- Contact -->
    <section v-show="activeTab === 'contact'">
      <div v-if="loadState === 'loading' && !profile" class="card" role="status" aria-label="載入中">
        <div class="skeleton" style="height: 44px" />
      </div>
      <div v-else-if="loadState === 'error'" class="card state" role="alert">
        <p>聯絡方式載入失敗</p>
        <button type="button" class="btn btn-secondary" @click="loadContacts">重試</button>
      </div>
      <div v-else-if="!contactOptions.length" class="card state">
        <p>請直接洽詢櫃台，或使用「問題回報」留言給我們</p>
      </div>
      <div v-else class="list cl">
        <button
          v-for="contact in contactOptions"
          :key="contact.label"
          type="button"
          class="list-row list-row--interactive contact-row"
          @click="handleContact(contact.action)"
        >
          <span class="tile" :class="`tile--${contact.icon}`">
            <svg v-if="contact.icon === 'phone'" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
            </svg>
            <svg v-else-if="contact.icon === 'line'" width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M19.365 9.863c.349 0 .63.285.63.631 0 .345-.281.63-.63.63H17.61v1.125h1.755c.349 0 .63.283.63.63 0 .344-.281.629-.63.629h-2.386c-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63h2.386c.349 0 .63.285.63.63 0 .349-.281.63-.63.63H17.61v1.125h1.755zm-3.855 3.016c0 .27-.174.51-.432.596-.064.021-.133.031-.199.031-.211 0-.391-.09-.51-.25l-2.443-3.317v2.94c0 .344-.279.629-.631.629-.346 0-.626-.285-.626-.629V8.108c0-.27.173-.51.43-.595.06-.023.136-.033.194-.033.195 0 .375.104.495.254l2.462 3.33V8.108c0-.345.282-.63.63-.63.345 0 .63.285.63.63v4.771zm-5.741 0c0 .344-.282.629-.631.629-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63.346 0 .628.285.628.63v4.771zm-2.466.629H4.917c-.345 0-.63-.285-.63-.629V8.108c0-.345.285-.63.63-.63.348 0 .63.285.63.63v4.141h1.756c.348 0 .629.283.629.63 0 .344-.282.629-.629.629M24 10.314C24 4.943 18.615.572 12 .572S0 4.943 0 10.314c0 4.811 4.27 8.842 10.035 9.608.391.082.923.258 1.058.59.12.301.079.766.038 1.08l-.164 1.02c-.045.301-.24 1.186 1.049.645 1.291-.539 6.916-4.078 9.436-6.975C23.176 14.393 24 12.458 24 10.314" />
            </svg>
            <svg v-else width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
              <polyline points="22,6 12,13 2,6" />
            </svg>
          </span>
          <span class="list-row__main contact-main">
            <span class="l">{{ contact.label }}</span>
            <span class="v">{{ contact.value }}</span>
            <span v-if="contact.description" class="d">{{ contact.description }}</span>
          </span>
          <span class="list-row__chevron"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg></span>
        </button>
      </div>

      <section v-if="loadState !== 'error' && (hoursRows.length || profile?.branch?.address)" class="card hours">
        <div class="hours__top">
          <h3>
            <svg v-if="hoursRows.length" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
            {{ hoursRows.length ? '營業時間' : '分店地址' }}
          </h3>
          <span v-if="isOpenNow !== null" class="badge badge--dot" :class="isOpenNow ? 'badge-success' : 'badge-warning'">{{ isOpenNow ? '現在營業中' : '目前休息中' }}</span>
        </div>
        <p class="hours__where">{{ profile?.branch?.name }}<template v-if="profile?.branch?.address">・{{ profile.branch.address }}</template></p>
        <div v-for="row in hoursRows" :key="row.label" class="hr"><span>{{ row.label }}</span><span>{{ row.value }}</span></div>
      </section>
    </section>

    <!-- FAQ -->
    <section v-show="activeTab === 'faq'">
      <div class="list faq">
        <div v-for="(item, index) in faqItems" :key="index" class="item">
          <button
            type="button"
            class="q"
            :class="{ open: expandedFaq === index }"
            :aria-expanded="expandedFaq === index"
            @click="toggleFaq(index)"
          >
            <span class="q__head">
              <b>{{ item.question }}</b>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </span>
          </button>
          <p v-show="expandedFaq === index" class="a">{{ item.answer }}</p>
        </div>
      </div>

      <div class="faq-footer">
        <p class="footnote">找不到您的問題？</p>
        <button type="button" class="btn btn-secondary btn-large" @click="activeTab = 'report'">
          提交問題回報
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6" /></svg>
        </button>
      </div>
    </section>

    <!-- Report -->
    <section v-show="activeTab === 'report'">
      <div v-if="submitSuccess" class="card state">
        <span class="state__art">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m20 6-11 11-5-5" />
          </svg>
        </span>
        <h2>問題已提交</h2>
        <p>我們會在 1-2 個工作天內回覆您</p>
        <button type="button" class="btn btn-tinted-gray btn-large" @click="submitSuccess = false">提交新問題</button>
      </div>

      <form v-else class="card card--flush" @submit.prevent="submitReport">
        <section class="form-section">
          <h2 class="form-section__title">問題內容</h2>
          <p class="form-section__desc">描述得越詳細，我們越快為您處理</p>
          <div class="stack">
            <div class="field">
              <label class="field__label" for="category">問題類別<span class="badge badge-error req">必填</span></label>
              <select id="category" v-model="reportForm.category" class="select">
                <option value="" disabled>請選擇問題類別</option>
                <option v-for="cat in reportCategories" :key="cat.value" :value="cat.value">{{ cat.label }}</option>
              </select>
            </div>
            <div class="field">
              <label class="field__label" for="subject">問題標題<span class="badge badge-error req">必填</span></label>
              <input id="subject" v-model="reportForm.subject" class="input" type="text" placeholder="簡述您遇到的問題" maxlength="50">
            </div>
            <div class="field">
              <div class="lab">
                <label class="field__label" for="description">詳細描述<span class="badge badge-error req">必填</span></label>
                <span class="cnt" :class="{ warn: descriptionLength >= 450 }">{{ descriptionLength }} / 500</span>
              </div>
              <textarea
                id="description"
                v-model="reportForm.description"
                class="textarea"
                placeholder="請詳細說明問題情況，包括發生時間、步驟等，以便我們更快為您解決"
                rows="5"
                maxlength="500"
              />
            </div>
            <div class="alert alert--info">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <path d="M12 16v-4M12 8h.01" />
              </svg>
              <span>提交後我們會透過您的會員 Email 或電話聯繫您</span>
            </div>
          </div>
        </section>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary btn-large" :disabled="isSubmitting">
            <span v-if="!isSubmitting">提交問題</span>
            <span v-else>提交中...</span>
          </button>
        </div>
      </form>
    </section>
  </main>
</template>

<style scoped>
.topbar { display: flex; align-items: center; padding: 14px 0 4px; }
.back-btn { width: 44px; height: 44px; background: var(--color-bg-primary); box-shadow: var(--shadow-sm); color: var(--color-text-primary); }
.ptitle { font-size: 34px; line-height: 1.2; font-weight: 700; letter-spacing: -0.01em; margin: 8px 0 16px; }
.tabs { display: flex; width: 100%; margin-bottom: 18px; }
.tabs button { flex: 1; height: 44px; }

.id { padding: 20px; margin-bottom: 16px; background: var(--color-accent-light); box-shadow: var(--shadow-sm); }
.id .eyebrow { color: var(--color-text-secondary); }
.id .code { font: 700 30px / 1.15 var(--font-mono); letter-spacing: 0.06em; margin: 8px 0 6px; color: var(--color-accent); overflow-wrap: anywhere; }
.id p { margin: 0; font-size: 14px; color: var(--color-text-secondary); }

.cl { --divider-inset: 72px; }
.contact-row { width: 100%; border: 0; background: var(--color-bg-primary); text-align: left; font: inherit; color: inherit; min-height: 76px; padding: 12px 16px; gap: 14px; }
.tile { width: 44px; height: 44px; border-radius: 14px; display: grid; place-items: center; flex-shrink: 0; background: var(--pastel-sky); color: var(--pastel-sky-ink); }
.tile--phone { background: var(--pastel-mint); color: var(--pastel-mint-ink); }
.tile--line { background: var(--color-success-light); color: var(--color-success-ink); }
.contact-main { overflow: visible; }
.l, .d { display: block; font-size: 13px; color: var(--color-text-secondary); }
.v { display: block; font-size: 16px; font-weight: 600; margin: 1px 0; }

.hours { padding: 20px; margin-top: 16px; }
.hours__top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.hours__top h3 { font-size: 17px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
.hours__where { margin: 0 0 6px; font-size: 14px; color: var(--color-text-secondary); }
.hr { display: flex; justify-content: space-between; padding: 10px 0; font-size: 15px; }
.hr + .hr { border-top: 1px solid var(--color-divider); }
.hr span:first-child { color: var(--color-text-secondary); }
.hr span:last-child { font-weight: 600; font-variant-numeric: tabular-nums; }

.faq .item { position: relative; }
.faq .item + .item::before { content: ''; position: absolute; top: 0; left: 16px; right: 0; height: 1px; background: var(--color-divider); }
.q { display: block; width: 100%; border: 0; background: none; text-align: left; font: inherit; color: inherit; padding: 0; cursor: pointer; }
.q__head { display: flex; align-items: center; gap: 12px; min-height: 60px; padding: 12px 16px; }
.q__head b { flex: 1; font-size: 16px; font-weight: 600; line-height: 1.4; }
.q__head svg { color: var(--color-text-secondary); transition: transform var(--duration-normal) var(--ease-out); }
.q.open .q__head svg { transform: rotate(180deg); color: var(--color-accent); }
.a { margin: 0 12px 12px; padding: 14px 16px; border-radius: 14px; background: var(--color-bg-quaternary); font-size: 15px; line-height: 1.65; color: var(--color-text-secondary); }
.faq-footer { text-align: center; margin-top: 22px; }
.faq-footer p { margin: 0 0 8px; color: var(--color-text-secondary); font-size: 13px; }

.state { text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 32px 24px; }
.state h2 { font-size: 22px; font-weight: 700; }
.state p { margin: 0; font-size: 15px; color: var(--color-text-secondary); }
.state__art { width: 72px; height: 72px; border-radius: 50%; display: grid; place-items: center; margin-bottom: 8px; background: var(--pastel-mint); color: var(--color-success-ink); }
.state .btn { margin-top: 16px; }

.stack { display: flex; flex-direction: column; gap: 18px; }
.lab { display: flex; align-items: center; justify-content: space-between; }
.req { margin-left: 8px; height: 20px; font-size: 11px; vertical-align: 1px; }
.cnt { font-size: 13px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.cnt.warn { color: var(--color-warning-ink); }
.form-actions .btn { flex: 1; }
@media (min-width: 1024px) {
  .form-actions { bottom: 0; } /* no tab bar on desktop */
}
</style>
