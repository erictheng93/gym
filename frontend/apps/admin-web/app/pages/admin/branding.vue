<script lang="ts">
const DEFAULT_BRANDING = {
  brandName: 'GymNexus',
  appSuffix: {
    admin: '',
    member: '',
    coach: 'Coach'
  },
  colors: {
    admin: { start: '#0a84ff', end: '#5e5ce6' },
    member: { start: '#30d158', end: '#34c759' },
    coach: { start: '#007AFF', end: '#5856D6' }
  }
}

const COLOR_PRESETS = [
  '#0a84ff', // Apple Blue
  '#30d158', // Apple Green
  '#ff9500', // Apple Orange
  '#ff375f', // Apple Pink
  '#5e5ce6', // Apple Purple
  '#64d2ff', // Apple Teal
  '#007AFF', // iOS Blue
  '#5856D6', // iOS Purple
]
</script>

<script setup lang="ts">
/**
 * Branding Settings Page
 * 品牌設定頁面 - 管理 Launch Screen 品牌配置
 */

definePageMeta({
  middleware: 'auth'
})

const config = useRuntimeConfig()
const toast = useToast()

// Loading states
const isLoading = ref(true)
const isSaving = ref(false)
// Until the stored branding is on screen, saving would replace it with the defaults
const loadFailed = ref(false)

// Branding form
const form = ref(JSON.parse(JSON.stringify(DEFAULT_BRANDING)))

// Preview theme state
const previewTheme = ref<'light' | 'dark'>('dark')

async function loadBranding() {
  isLoading.value = true
  loadFailed.value = false
  try {
    const response = await fetch(`${config.public.apiUrl}/tenant/settings/branding`, {
      credentials: 'include'
    })

    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = await response.json()
    if (data.success && data.data) {
      // Merge fetched data with defaults
      form.value = {
        brandName: data.data.brandName || 'GymNexus',
        appSuffix: {
          admin: data.data.appSuffix?.admin ?? '',
          member: data.data.appSuffix?.member ?? '',
          coach: data.data.appSuffix?.coach ?? 'Coach'
        },
        colors: {
          admin: {
            start: data.data.colors?.admin?.start || '#0a84ff',
            end: data.data.colors?.admin?.end || '#5e5ce6'
          },
          member: {
            start: data.data.colors?.member?.start || '#30d158',
            end: data.data.colors?.member?.end || '#34c759'
          },
          coach: {
            start: data.data.colors?.coach?.start || '#007AFF',
            end: data.data.colors?.coach?.end || '#5856D6'
          }
        }
      }
    }
  } catch (error) {
    console.error('Failed to fetch branding:', error)
    loadFailed.value = true
  } finally {
    isLoading.value = false
  }
}
onMounted(loadBranding)

// Save branding
async function handleSave() {
  isSaving.value = true

  try {
    const response = await fetch(`${config.public.apiUrl}/tenant/settings`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json'
      },
      credentials: 'include',
      body: JSON.stringify({
        branding: form.value
      })
    })

    const data = await response.json()

    if (data.success) {
      toast.success('品牌設定已儲存')
    } else {
      toast.error(data.error || '儲存失敗')
    }
  } catch (error) {
    console.error('Failed to save branding:', error)
    toast.error('儲存失敗，請稍後再試')
  } finally {
    isSaving.value = false
  }
}

// Reset to defaults
function handleReset() {
  form.value = JSON.parse(JSON.stringify(DEFAULT_BRANDING))
  toast.info('已重置為預設值')
}

// Color presets
const colorPresets = COLOR_PRESETS

const APPS = [
  { key: 'admin', label: 'Admin Web', suffixLabel: 'Admin Web 後綴', placeholder: '留空' },
  { key: 'member', label: 'Member App', suffixLabel: 'Member App 後綴', placeholder: '留空' },
  { key: 'coach', label: 'Coach App', suffixLabel: 'Coach App 後綴', placeholder: 'Coach' }
] as const

type AppKey = typeof APPS[number]['key']
type ColorEnd = 'start' | 'end'

const COLOR_ENDS: { key: ColorEnd, label: string }[] = [
  { key: 'start', label: '起始色' },
  { key: 'end', label: '結束色' }
]

// Only commit complete #RRGGBB values, same rule as FormColorPicker
function setColor(app: AppKey, end: ColorEnd, value: string) {
  if (/^#[0-9A-Fa-f]{6}$/.test(value)) form.value.colors[app][end] = value
}

function isPreset(current: string, preset: string) {
  return current.toLowerCase() === preset.toLowerCase()
}
</script>

<template>
  <main class="page">
    <header class="page-header rise">
      <div>
        <p class="eyebrow">系統管理</p>
        <h1 class="page-header__title">品牌設定</h1>
        <p class="page-header__subtitle">自訂 Launch Screen 的品牌名稱和顏色</p>
      </div>
      <div class="page-header__actions">
        <button type="button" class="btn btn-tinted-gray" :disabled="isSaving" @click="handleReset">
          重置預設
        </button>
        <button type="button" class="btn btn-primary" :disabled="isSaving || isLoading || loadFailed" @click="handleSave">
          {{ isSaving ? '儲存中...' : '儲存變更' }}
        </button>
      </div>
    </header>

    <div v-if="isLoading" class="loading-container">
      <div class="spinner" />
      <p>載入中...</p>
    </div>

    <div v-else-if="loadFailed" class="alert alert--error" role="alert">
      <span>載入品牌設定失敗，為避免覆蓋現有設定，暫時無法編輯。</span>
      <button type="button" class="btn btn-secondary btn-small" @click="loadBranding">重試</button>
    </div>

    <div v-else class="brand-layout">
      <div class="card card--flush rise" style="--i: 1">
        <div class="form-section">
          <h2 class="form-section__title">品牌名稱</h2>
          <p class="form-section__desc">顯示在 Launch Screen 的主要名稱</p>
          <div class="field">
            <label class="field__label" for="brand-name">品牌名稱 <span class="required-mark">*</span></label>
            <input id="brand-name" v-model="form.brandName" class="input" placeholder="GymNexus" maxlength="50" required>
            <span class="field__hint">最多 50 字</span>
          </div>
        </div>

        <div class="form-section">
          <h2 class="form-section__title">應用程式後綴</h2>
          <p class="form-section__desc">各應用程式的名稱後綴（可留空）</p>
          <div class="form-grid suffix-grid">
            <div v-for="app in APPS" :key="app.key" class="field">
              <label class="field__label" :for="`suffix-${app.key}`">{{ app.suffixLabel }}</label>
              <input
                :id="`suffix-${app.key}`"
                v-model="form.appSuffix[app.key]"
                class="input"
                :placeholder="app.placeholder"
                maxlength="20"
              >
            </div>
          </div>
        </div>

        <div class="form-section">
          <h2 class="form-section__title">漸層顏色</h2>
          <p class="form-section__desc">各應用程式 Logo 的漸層顏色</p>
          <div v-for="app in APPS" :key="app.key" class="app-block">
            <div class="app-block__head">
              <span
                class="app-block__chip"
                :style="{ background: `linear-gradient(135deg, ${form.colors[app.key].start}, ${form.colors[app.key].end})` }"
              />
              <strong>{{ app.label }}</strong>
              <span class="app-block__range">{{ form.colors[app.key].start.toUpperCase() }} → {{ form.colors[app.key].end.toUpperCase() }}</span>
            </div>
            <div class="form-grid">
              <div v-for="end in COLOR_ENDS" :key="end.key" class="field">
                <label class="field__label" :for="`hex-${app.key}-${end.key}`">{{ end.label }}</label>
                <div class="cp">
                  <label class="cp__swatch" :style="{ background: form.colors[app.key][end.key] }">
                    <input
                      type="color"
                      class="cp__native"
                      :value="form.colors[app.key][end.key]"
                      :aria-label="`${app.label} ${end.label} 色彩選擇器`"
                      @input="setColor(app.key, end.key, ($event.target as HTMLInputElement).value)"
                    >
                  </label>
                  <input
                    :id="`hex-${app.key}-${end.key}`"
                    class="input cp__hex"
                    :value="form.colors[app.key][end.key]"
                    maxlength="7"
                    @input="setColor(app.key, end.key, ($event.target as HTMLInputElement).value)"
                  >
                </div>
                <div class="presets" role="group" :aria-label="`${app.label} ${end.label} 預設色`">
                  <button
                    v-for="preset in colorPresets"
                    :key="preset"
                    type="button"
                    class="preset"
                    :class="{ 'is-on': isPreset(form.colors[app.key][end.key], preset) }"
                    :style="{ '--c': preset }"
                    :aria-label="preset"
                    :aria-pressed="isPreset(form.colors[app.key][end.key], preset)"
                    @click="setColor(app.key, end.key, preset)"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <aside class="card preview-card rise" style="--i: 2">
        <div class="card__header">
          <h2 class="card__title">即時預覽</h2>
          <div class="segmented" role="group" aria-label="預覽主題">
            <button type="button" :aria-pressed="previewTheme === 'light'" @click="previewTheme = 'light'">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
              淺色
            </button>
            <button type="button" :aria-pressed="previewTheme === 'dark'" @click="previewTheme = 'dark'">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
              深色
            </button>
          </div>
        </div>

        <div class="stage">
          <LaunchScreenPreview
            v-for="app in APPS"
            :key="app.key"
            :brand-name="form.brandName"
            :suffix="form.appSuffix[app.key]"
            :colors="form.colors[app.key]"
            :theme="previewTheme"
            :app-label="app.label"
          />
        </div>

        <div class="alert alert--info">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
            <path d="M12 16v-4M12 8h.01" />
          </svg>
          <span>儲存後需重新載入頁面才能看到實際效果</span>
        </div>
      </aside>
    </div>
  </main>
</template>

<style scoped>
.brand-layout { display: grid; grid-template-columns: minmax(0, 1fr) 440px; gap: 16px; align-items: start; }
.required-mark { color: var(--color-error-ink); }
.suffix-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }

.app-block { padding: 20px 0; }
.app-block:first-of-type { padding-top: 0; }
.app-block + .app-block { border-top: 1px solid var(--color-divider); }
.app-block__head { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
.app-block__chip { width: 44px; height: 28px; border-radius: 9px; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.06); }
.app-block__head strong { font-size: 15px; }
.app-block__range { margin-left: auto; font-size: 12px; color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }

.cp { display: flex; align-items: center; gap: 10px; }
.cp__swatch { position: relative; width: 44px; height: 44px; border-radius: 12px; flex-shrink: 0; cursor: pointer; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.08); overflow: hidden; }
.cp__native { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.cp__swatch:focus-within { box-shadow: 0 0 0 3px var(--color-accent-light), inset 0 0 0 1px rgba(0, 0, 0, 0.08); }
.cp__hex { font-family: var(--font-mono); font-size: 14px; text-transform: uppercase; letter-spacing: 0.02em; min-width: 0; }
.presets { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px; }
.preset { width: 22px; height: 22px; border-radius: 50%; border: 0; padding: 0; background: var(--c); cursor: pointer; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.08); transition: transform var(--duration-fast) var(--ease-out); }
.preset:hover { transform: scale(1.15); }
.preset.is-on { box-shadow: 0 0 0 2px var(--color-bg-primary), 0 0 0 4px var(--c); }

.preview-card { position: sticky; top: 16px; padding: 20px; }
.preview-card .card__header { margin-bottom: 16px; }
.segmented button { display: inline-flex; align-items: center; gap: 6px; }
.stage { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; padding: 22px 16px 16px; border-radius: var(--radius-lg); background: var(--color-bg-tertiary); }
.preview-card .alert { margin-top: 16px; }

.loading-container { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: var(--space-3xl); color: var(--color-text-secondary); }
.spinner { width: 32px; height: 32px; border: 3px solid var(--color-divider); border-top-color: var(--color-accent); border-radius: 50%; animation: spin 1s linear infinite; margin-bottom: var(--space-md); }
@keyframes spin { to { transform: rotate(360deg); } }

@media (max-width: 1200px) {
  .brand-layout { grid-template-columns: minmax(0, 1fr); }
  .preview-card { position: static; }
}
@media (max-width: 768px) {
  .suffix-grid, .brand-layout .form-grid { grid-template-columns: minmax(0, 1fr); }
  .stage { gap: 8px; padding: 16px 8px 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .spinner { animation: none; }
}
</style>
