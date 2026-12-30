<script setup lang="ts">
import { useContractTemplates, type ContractTemplate } from '~/composables/useContractTemplates'
import type { PlanType } from '~/composables/usePlans'

definePageMeta({ middleware: 'auth' })

const { user } = useAuth()
const canEdit = computed(() => user.value?.role === 'admin')
const { confirm } = useConfirm()
const api = useContractTemplates()
const labels = { COUNT_BASED: '教練課（計次）', TIME_BASED: '會籍（期間制）' }
const selected = ref<PlanType>('COUNT_BASED')
const editor = ref<HTMLTextAreaElement>()
const fields = ref<string[]>([])
const loading = ref(true)
const loadError = ref('')
const busy = ref(false)

function planState() {
  return {
    active: undefined as ContractTemplate | undefined,
    history: [] as ContractTemplate[],
    name: '', body: '', preview: '', error: '', conflict: false
  }
}
const plans = reactive({ COUNT_BASED: planState(), TIME_BASED: planState() })
const plan = computed(() => plans[selected.value])
function changed(p: ReturnType<typeof planState>) {
  return p.name !== (p.active?.name ?? '') || p.body !== (p.active?.body ?? '')
}
const dirty = computed(() => Object.values(plans).some(changed))

async function load(latest?: PlanType) {
  if (latest) busy.value = true
  else loading.value = true
  loadError.value = ''
  try {
    const data = await api.list()
    fields.value = data.fields
    for (const type of Object.keys(plans) as PlanType[]) {
      if (latest && latest !== type) continue
      const p = plans[type]
      const versions = data.templates.filter(t => t.planType === type)
      p.active = versions.find(t => t.isActive)
      p.history = versions.filter(t => !t.isActive)
      if (!latest) {
        p.name = p.active?.name ?? ''
        p.body = p.active?.body ?? ''
      }
      p.conflict = false
      p.error = ''
    }
  } catch {
    const message = '無法載入合約範本，請重試。'
    if (latest) plans[latest].error = message
    else loadError.value = message
  } finally {
    busy.value = false
    loading.value = false
  }
}

function beforeUnload(event: Event) {
  if (dirty.value) event.preventDefault()
}
onMounted(() => {
  window.addEventListener('beforeunload', beforeUnload)
  load()
})
onUnmounted(() => window.removeEventListener('beforeunload', beforeUnload))
onBeforeRouteLeave(() => !dirty.value || confirm({
  title: '離開合約範本？', message: '離開後會失去尚未發布的內容。', confirmText: '離開'
}))

async function insert(field: string) {
  const area = editor.value!
  const token = '{{' + field + '}}'
  if (area.value.length - (area.selectionEnd - area.selectionStart) + token.length > area.maxLength) {
    plan.value.error = '條款不可超過 20,000 字。'
    return
  }
  const { selectionStart: start, selectionEnd: end } = area
  plan.value.body = area.value.slice(0, start) + token + area.value.slice(end)
  await nextTick()
  area.focus()
  area.setSelectionRange(start + token.length, start + token.length)
}

for (const p of Object.values(plans)) {
  watch(() => p.body, () => {
    p.preview = ''
    p.error = ''
  })
}

async function restore(template: ContractTemplate) {
  if (changed(plan.value) && !await confirm({
    title: '載入歷史版本？', message: '這會覆蓋編輯區尚未發布的內容。', confirmText: '載入'
  })) return
  plan.value.name = template.name
  plan.value.body = template.body
  editor.value?.focus()
}

async function submit(action: 'publish' | 'preview' | 'download') {
  const p = plan.value
  if (action === 'publish' && !await confirm({
    title: '發布新版本？', message: '新合約會使用這個版本。已建立的草稿仍用原本的條款。', confirmText: '發布'
  })) return
  busy.value = true
  p.error = ''
  try {
    if (action === 'publish') {
      const saved = await api.publish(selected.value, p.name, p.body, p.active?.version ?? null)
      if (p.active) p.history.unshift({ ...p.active, isActive: false })
      p.active = saved
      p.name = saved.name
      p.body = saved.body
    } else if (action === 'preview') {
      p.preview = await api.preview(selected.value, p.body)
    } else {
      await api.download(selected.value, p.body)
    }
  } catch (error) {
    if (action === 'publish' && (error as { status?: number })?.status === 409) p.conflict = true
    p.error = error instanceof Error ? error.message : '操作失敗，請重試。'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="page">
    <PageHeader title="合約範本" />
    <p v-if="loading" role="status">載入中…</p>
    <div v-else-if="loadError" class="alert alert--error" role="alert">
      {{ loadError }}
      <button class="btn btn-secondary btn-small" @click="load()">重試</button>
    </div>
    <div v-else class="stack">
      <div class="row">
        <div class="segmented" role="group" aria-label="方案類型">
          <button
            v-for="(label, type) in labels" :key="type" :aria-pressed="selected === type"
            :disabled="busy" @click="selected = type"
          >
            {{ label }}
          </button>
        </div>
        <span v-if="plan.active" class="badge badge-success badge--dot" role="status">使用中 · 第 {{ plan.active.version }} 版</span>
      </div>
      <p v-if="!plan.active" class="alert alert--warning" role="status">尚未設定，目前無法簽約</p>
      <div v-if="canEdit" class="workspace" :aria-busy="busy">
        <section class="card card-pad stack">
          <div class="row">
            <h2>編輯範本</h2>
            <span v-if="changed(plan)" class="badge badge-warning">尚未發布</span>
          </div>
          <label class="field">
            <span class="field__label">範本名稱</span>
            <input v-model="plan.name" class="input" required maxlength="100" :disabled="busy">
          </label>
          <div class="field">
            <span class="field__label">插入欄位</span>
            <div class="row">
              <button
                v-for="field in fields" :key="field" class="btn btn-secondary btn-small"
                :disabled="busy" @click="insert(field)"
              >
                {{ field }}
              </button>
            </div>
            <span v-if="selected === 'COUNT_BASED'" class="field__hint">計次套票的「到期日」是可退費的最後一天，之後仍可上完剩餘堂數。</span>
          </div>
          <label class="field">
            <span class="field__label">合約條款</span>
            <textarea
              ref="editor" v-model="plan.body" class="textarea" required rows="10" maxlength="20000"
              :disabled="busy" placeholder="輸入條款，點選上方欄位插入會員或合約資料。"
            />
          </label>
          <p v-if="plan.error" role="alert" class="alert alert--error">{{ plan.error }}</p>
          <button v-if="plan.conflict" class="btn btn-secondary" :disabled="busy" @click="load(selected)">載入最新版本</button>
          <button
            class="btn btn-primary" :disabled="busy || plan.conflict || !changed(plan) || !plan.name.trim() || !plan.body.trim()"
            @click="submit('publish')"
          >
            發布新版本
          </button>
        </section>
        <section class="card card-pad stack">
          <h2>條款預覽</h2>
          <div class="row">
            <button class="btn btn-secondary" :disabled="busy || !plan.body.trim()" @click="submit('preview')">更新預覽</button>
            <button class="btn btn-secondary" :disabled="busy || !plan.body.trim()" @click="submit('download')">下載預覽 PDF</button>
          </div>
          <p v-if="plan.preview" class="terms preview" aria-live="polite">{{ plan.preview }}</p>
          <p v-else class="hint">點選「更新預覽」查看帶入示範資料的條款。</p>
        </section>
      </div>
      <section v-else-if="plan.active" class="card card-pad stack">
        <h2>{{ plan.active.name }}</h2>
        <p class="terms">{{ plan.active.body }}</p>
      </section>
      <section class="card card-pad stack">
        <h2>歷史版本</h2>
        <p v-if="!plan.history.length" class="hint">尚無歷史版本</p>
        <div v-for="item in plan.history" :key="item.version" class="row version">
          <details>
            <summary>第 {{ item.version }} 版 · {{ item.name }}</summary>
            <p class="terms">{{ item.body }}</p>
          </details>
          <button v-if="canEdit" class="btn btn-secondary btn-small" :disabled="busy" @click="restore(item)">載入到編輯區</button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.stack { display: flex; flex-direction: column; gap: 16px; min-width: 0; overflow-wrap: anywhere; }
.row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.workspace { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
h2 { font-size: var(--fs-title-3); }
.hint { color: var(--color-text-secondary); }
.terms { white-space: pre-wrap; line-height: 1.8; }
.preview { max-height: 65vh; overflow: auto; }
.version { border-top: 1px solid var(--color-divider); padding-top: 12px; align-items: baseline; }
details { flex: 1 1 180px; min-width: 0; }
summary { cursor: pointer; }
details p { margin-top: 12px; }
@media (max-width: 900px) {
  .workspace { grid-template-columns: minmax(0, 1fr); }
  .segmented button { height: 40px; padding: 0 10px; }
}
</style>
