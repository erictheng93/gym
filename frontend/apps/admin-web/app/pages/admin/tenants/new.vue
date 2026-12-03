<script setup lang="ts">
/**
 * Create Tenant Page
 * 建立租戶頁面
 */

definePageMeta({
  middleware: 'auth'
})

const router = useRouter()
const { user } = useAuth()
// Creating tenants is platform-level; the session user only exists on the client, so decide after mount
const mounted = ref(false)
onMounted(() => { mounted.value = true })
const isSuperAdmin = computed(() => user.value?.role === 'super_admin')
const config = useRuntimeConfig()
const apiBaseUrl = config.public?.apiBaseUrl || 'http://localhost:8056'

const isLoading = ref(false)
const form = ref({
  name: '',
  slug: '',
  email: '',
  phone: '',
  plan_type: 'starter' as 'starter' | 'professional' | 'enterprise' | 'custom',
  billing_cycle: 'monthly' as 'monthly' | 'yearly',
  max_members: 100,
  max_employees: 10,
  max_branches: 1,
  trial_days: 14
})

const errors = ref<Record<string, string>>({})

// Plan configurations
const planConfigs = {
  starter: {
    label: '入門版',
    max_members: 100,
    max_employees: 10,
    max_branches: 1,
    features: ['基礎會員管理', '課程預約', '考勤打卡', '簡單報表']
  },
  professional: {
    label: '專業版',
    max_members: 500,
    max_employees: 30,
    max_branches: 3,
    features: ['進階會員管理', '課程預約', '考勤打卡', '詳細報表', '電子合約', '自動提醒']
  },
  enterprise: {
    label: '企業版',
    max_members: 2000,
    max_employees: 100,
    max_branches: 10,
    features: ['企業級管理', '多分店管理', 'API 存取', '自訂報表', '進階權限控制', '優先支援']
  },
  custom: {
    label: '自訂版',
    max_members: 0,
    max_employees: 0,
    max_branches: 0,
    features: ['自訂配額', '客製化功能', '專屬支援']
  }
}

// Auto-generate slug from name
watch(() => form.value.name, (newName) => {
  if (!form.value.slug || form.value.slug === '') {
    form.value.slug = newName
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9-]/g, '')
  }
})

// Update quotas when plan changes
watch(() => form.value.plan_type, (newPlan) => {
  if (newPlan !== 'custom') {
    const plan = planConfigs[newPlan]
    form.value.max_members = plan.max_members
    form.value.max_employees = plan.max_employees
    form.value.max_branches = plan.max_branches
  }
})

// Validate form
const validateForm = () => {
  errors.value = {}

  if (!form.value.name.trim()) {
    errors.value.name = '請輸入租戶名稱'
  }

  if (!form.value.slug.trim()) {
    errors.value.slug = '請輸入租戶標識符'
  } else if (!/^[a-z0-9-]+$/.test(form.value.slug)) {
    errors.value.slug = '標識符只能包含小寫字母、數字和連字號'
  }

  if (!form.value.email.trim()) {
    errors.value.email = '請輸入電子郵件'
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.value.email)) {
    errors.value.email = '請輸入有效的電子郵件地址'
  }

  if (form.value.max_members <= 0) {
    errors.value.max_members = '會員配額必須大於 0'
  }

  if (form.value.max_employees <= 0) {
    errors.value.max_employees = '員工配額必須大於 0'
  }

  if (form.value.max_branches <= 0) {
    errors.value.max_branches = '分店配額必須大於 0'
  }

  return Object.keys(errors.value).length === 0
}

// Submit form
const handleSubmit = async () => {
  if (!validateForm()) {
    useToast().error('請修正表單錯誤')
    return
  }

  isLoading.value = true
  try {
    const response = await fetch(`${apiBaseUrl}/api/admin/tenants`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(form.value),
    })

    if (!response.ok) {
      const error = await response.json()
      throw new Error(error.message || `HTTP ${response.status}`)
    }

    const result = await response.json()

    if (result.success) {
      useToast().success('租戶建立成功')
      router.push('/admin/tenants')
    } else {
      useToast().error(result.message || '建立租戶失敗')
    }
  } catch (error: any) {
    console.error('Failed to create tenant:', error)
    useToast().error(error.message || '建立租戶時發生錯誤')
  } finally {
    isLoading.value = false
  }
}

const selectedPlan = computed(() => planConfigs[form.value.plan_type])
const isCustom = computed(() => form.value.plan_type === 'custom')
const fmt = (n: number) => new Intl.NumberFormat('zh-TW').format(n)
const billingLabel = computed(() => (form.value.billing_cycle === 'monthly' ? '月付' : '年付'))

// Cancel and go back
const handleCancel = () => {
  router.back()
}
</script>

<template>
  <main class="page">
    <header class="page-header rise">
      <div>
        <button type="button" class="btn btn-ghost btn-small back" @click="handleCancel">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
          返回列表
        </button>
        <h1 class="page-header__title">建立新租戶</h1>
        <p class="page-header__subtitle">設定新租戶的基本資訊和配額限制</p>
      </div>
    </header>

    <AdminPlatformOnly v-if="mounted && !isSuperAdmin" />

    <div v-else-if="mounted" class="new-layout">
      <form class="card card--flush rise" style="--i: 1" @submit.prevent="handleSubmit">
        <div class="form-section">
          <h2 class="form-section__title">基本資訊</h2>
          <p class="form-section__desc">租戶名稱與聯絡方式，標識符會用於產生租戶專屬網域。</p>
          <div class="form-grid">
            <div class="field">
              <label class="field__label" for="tenant-name">租戶名稱 <span class="req">*</span></label>
              <input id="tenant-name" v-model="form.name" type="text" class="input" :aria-invalid="!!errors.name" placeholder="例如：健身中心" />
              <span v-if="errors.name" class="field__error">{{ errors.name }}</span>
            </div>
            <div class="field">
              <label class="field__label" for="tenant-slug">租戶標識符（Slug） <span class="req">*</span></label>
              <input id="tenant-slug" v-model="form.slug" type="text" class="input" :aria-invalid="!!errors.slug" placeholder="例如：gym-center" />
              <span v-if="errors.slug" class="field__error">{{ errors.slug }}</span>
              <span class="field__hint">用於生成租戶專屬域名</span>
            </div>
            <div class="field">
              <label class="field__label" for="tenant-email">電子郵件 <span class="req">*</span></label>
              <input id="tenant-email" v-model="form.email" type="email" class="input" :aria-invalid="!!errors.email" placeholder="admin@example.com" />
              <span v-if="errors.email" class="field__error">{{ errors.email }}</span>
            </div>
            <div class="field">
              <label class="field__label" for="tenant-phone">電話</label>
              <input id="tenant-phone" v-model="form.phone" type="tel" class="input" placeholder="02-1234-5678" />
            </div>
          </div>
        </div>

        <div class="form-section">
          <h2 class="form-section__title">套餐選擇</h2>
          <p class="form-section__desc">選擇套餐後會自動帶入會員、員工、分店配額；自訂版可手動輸入。</p>
          <div class="plans" role="radiogroup" aria-label="套餐">
            <label v-for="(planConfig, key) in planConfigs" :key="key" class="plan" :class="{ 'is-on': form.plan_type === key }">
              <input v-model="form.plan_type" class="sr" type="radio" name="plan_type" :value="key" />
              <span class="plan__top">
                <span class="plan__radio" aria-hidden="true" />
                <span class="plan__name">{{ planConfig.label }}</span>
              </span>
              <span v-if="key !== 'custom'" class="plan__lim">
                <span><b>{{ fmt(planConfig.max_members) }}</b>會員</span>
                <span><b>{{ fmt(planConfig.max_employees) }}</b>員工</span>
                <span><b>{{ fmt(planConfig.max_branches) }}</b>分店</span>
              </span>
              <span v-else class="plan__lim"><span class="plan__custom">自訂配額</span></span>
            </label>
          </div>
          <div class="form-grid quota-grid">
            <div class="field">
              <label class="field__label" for="max-members">最大會員數</label>
              <input id="max-members" v-model.number="form.max_members" type="number" min="1" class="input" :readonly="!isCustom" :aria-invalid="!!errors.max_members" />
              <span v-if="errors.max_members" class="field__error">{{ errors.max_members }}</span>
            </div>
            <div class="field">
              <label class="field__label" for="max-employees">最大員工數</label>
              <input id="max-employees" v-model.number="form.max_employees" type="number" min="1" class="input" :readonly="!isCustom" :aria-invalid="!!errors.max_employees" />
              <span v-if="errors.max_employees" class="field__error">{{ errors.max_employees }}</span>
            </div>
            <div class="field">
              <label class="field__label" for="max-branches">最大分店數</label>
              <input id="max-branches" v-model.number="form.max_branches" type="number" min="1" class="input" :readonly="!isCustom" :aria-invalid="!!errors.max_branches" />
              <span v-if="errors.max_branches" class="field__error">{{ errors.max_branches }}</span>
            </div>
            <p class="field__hint full">配額來自所選套餐；選擇「自訂版」時三個欄位可編輯，且每項必須大於 0。</p>
          </div>
        </div>

        <div class="form-section">
          <h2 class="form-section__title">計費設定</h2>
          <p class="form-section__desc">計費週期與試用期長度。</p>
          <div class="form-grid">
            <div class="field">
              <label class="field__label" for="billing-cycle">計費週期</label>
              <select id="billing-cycle" v-model="form.billing_cycle" class="select">
                <option value="monthly">月付</option>
                <option value="yearly">年付</option>
              </select>
            </div>
            <div class="field">
              <label class="field__label" for="trial-days">試用期（天數）</label>
              <input id="trial-days" v-model.number="form.trial_days" type="number" class="input" min="0" max="90" />
              <span class="field__hint">設置為 0 則不啟用試用期</span>
            </div>
          </div>
        </div>

        <div class="form-actions">
          <button type="button" class="btn btn-tinted-gray" :disabled="isLoading" @click="handleCancel">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="isLoading">
            {{ isLoading ? '建立中...' : '建立租戶' }}
          </button>
        </div>
      </form>

      <aside class="card card-pad sum rise" style="--i: 2" aria-label="方案摘要">
        <div class="sum__plan">
          <span class="tile" aria-hidden="true">
            <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
          </span>
          <div>
            <h3>{{ selectedPlan.label }}</h3>
            <p>{{ form.name || '尚未命名' }} · {{ form.slug || '—' }}</p>
          </div>
        </div>
        <div>
          <h4>配額上限</h4>
          <div class="sum__q">
            <div><b>{{ fmt(form.max_members) }}</b><span>會員</span></div>
            <div><b>{{ fmt(form.max_employees) }}</b><span>員工</span></div>
            <div><b>{{ fmt(form.max_branches) }}</b><span>分店</span></div>
          </div>
        </div>
        <div>
          <h4>包含功能</h4>
          <ul class="sum__f">
            <li v-for="feature in selectedPlan.features" :key="feature">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>
              {{ feature }}
            </li>
          </ul>
        </div>
        <div>
          <div class="sum__row"><span>計費週期</span><b>{{ billingLabel }}</b></div>
          <div class="sum__row"><span>試用期</span><b class="num">{{ form.trial_days || 0 }} 天</b></div>
        </div>
      </aside>
    </div>
  </main>
</template>

<style scoped>
.new-layout { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 16px; align-items: start; }
.req { color: var(--color-error-ink); }
.back { margin-left: -14px; margin-bottom: 6px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.plans { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.plan { position: relative; display: flex; flex-direction: column; gap: 14px; padding: 16px; border-radius: var(--radius-lg); background: var(--color-bg-quaternary); cursor: pointer; transition: box-shadow var(--duration-normal) var(--ease-out), background var(--duration-normal); }
.plan:hover { background: var(--color-bg-tertiary); }
.plan.is-on { background: var(--color-accent-light); box-shadow: inset 0 0 0 2px var(--color-accent); }
.plan:has(:focus-visible) { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.plan__top { display: flex; align-items: center; gap: 10px; }
.plan__radio { width: 20px; height: 20px; border-radius: 50%; box-shadow: inset 0 0 0 2px var(--color-text-quaternary); flex-shrink: 0; background: var(--color-bg-primary); }
.plan.is-on .plan__radio { box-shadow: inset 0 0 0 6px var(--color-accent); }
.plan__name { font-size: 16px; font-weight: 600; }
.plan__lim { display: flex; gap: 14px; font-size: 12px; color: var(--color-text-secondary); }
.plan__lim span { display: flex; flex-direction: column; gap: 1px; }
.plan__lim b { font-size: 18px; color: var(--color-text-primary); font-weight: 700; font-variant-numeric: tabular-nums; }
.plan__custom { font-size: 13px; padding: 7px 0; }
.quota-grid { margin-top: 20px; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.input[readonly] { color: var(--color-text-secondary); background: var(--color-bg-quaternary); }
.input[aria-invalid='true'] { box-shadow: inset 0 0 0 1.5px var(--color-error); }
.form-actions { border-top: 1px solid var(--color-divider); }
.sum { position: sticky; top: 16px; display: flex; flex-direction: column; gap: 18px; }
.sum__plan { display: flex; align-items: center; gap: 12px; }
.sum__plan .tile { width: 44px; height: 44px; border-radius: 14px; display: grid; place-items: center; background: var(--pastel-lavender); color: var(--pastel-lavender-ink); }
.sum__plan h3 { font-size: 20px; font-weight: 700; line-height: 1.2; }
.sum__plan p { font-size: 12px; color: var(--color-text-secondary); }
.sum h4 { font-size: 12px; letter-spacing: 0.06em; color: var(--color-text-secondary); font-weight: 600; margin-bottom: 10px; }
.sum__q { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.sum__q div { padding: 12px 10px; border-radius: var(--radius-md); background: var(--color-bg-quaternary); display: flex; flex-direction: column; gap: 2px; }
.sum__q b { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
.sum__q span { font-size: 12px; color: var(--color-text-secondary); }
.sum__f { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 9px; font-size: 14px; }
.sum__f li { display: flex; gap: 8px; align-items: center; }
.sum__f svg { color: var(--color-success-ink); flex-shrink: 0; }
.sum__row { display: flex; justify-content: space-between; font-size: 14px; padding: 11px 0; border-top: 1px solid var(--color-divider); }
.sum__row span:first-child { color: var(--color-text-secondary); }
.sum__row b { font-weight: 600; }
@media (max-width: 960px) {
  .new-layout { grid-template-columns: minmax(0, 1fr); }
  .sum { position: static; }
  .plans, .quota-grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
