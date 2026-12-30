<script setup lang="ts">
import { useStoreManager } from '~/composables/useStoreManager'
import type { ContractView } from '~/composables/useContracts'
import { useLegacyContracts, type LegacyDocument, type LegacySummary } from '~/composables/useLegacyContracts'

const props = defineProps<{ memberId: string; contracts: ContractView[] }>()
const { isStoreManager } = useStoreManager()
const api = useLegacyContracts(props.memberId)
const rows = ref<LegacySummary[]>([])
const listError = ref('')
const selected = ref<LegacySummary | null>(null)
const detail = ref<LegacyDocument | null>(null)
const error = ref('')
const contractId = ref('')
const reason = ref('')
const saving = ref(false)
const canSave = computed(() => !saving.value && !!reason.value.trim() && (detail.value?.linked || !!contractId.value))

const time = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
})
const timestamp = (value: string) => time.format(new Date(value))
const ink = computed(() => {
  const strokes = detail.value?.signature
  if (!strokes) return null
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  const paths = strokes.map(stroke => {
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

async function load() {
  listError.value = ''
  try {
    rows.value = await api.list()
  } catch (e) {
    listError.value = e instanceof Error ? e.message : '歷史合約載入失敗'
  }
}
onMounted(load)

let request = 0
async function open(row: LegacySummary) {
  const current = ++request
  selected.value = row
  try {
    const data = await api.read(row.id)
    if (current === request) detail.value = data
  } catch (e) {
    if (current === request) error.value = e instanceof Error ? e.message : '無法查閱全文'
  }
}

function close() {
  if (saving.value) return
  request++
  selected.value = detail.value = null
  contractId.value = reason.value = error.value = ''
}

async function save() {
  const doc = detail.value
  if (!doc || !canSave.value) return
  saving.value = true
  error.value = ''
  try {
    const state = await api.link(doc.id, doc.linked ? null : contractId.value, reason.value.trim(), doc.version)
    Object.assign(doc, state)
    contractId.value = reason.value = ''
    // Reading the document again would record an extra audit event.
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '連結更新失敗'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section v-if="rows.length || listError" class="history" aria-label="歷史合約">
    <h2>歷史合約</h2>
    <p v-if="listError" role="alert">{{ listError }} <button class="btn btn-secondary btn-small" @click="load">重試</button></p>
    <template v-else>
      <p v-if="isStoreManager" class="muted">開啟全文會留下查閱紀錄</p>
      <ul class="card">
        <li v-for="row in rows" :key="row.id">
          <div><strong>{{ row.title }}</strong><p class="muted">簽約日 {{ timestamp(row.signedAt).slice(0, 10) }}</p></div>
          <span class="badge" :class="{ 'badge-success': row.linked }">{{ row.linked ? '已連結' : '未連結' }}</span>
          <button v-if="isStoreManager" class="btn btn-secondary btn-small" @click="open(row)">查看</button>
        </li>
      </ul>
    </template>
  </section>
  <AppModal :model-value="!!selected" title="歷史合約" max-width="lg" :dismissible="!saving" @update:model-value="close">
    <div v-if="detail" class="document">
      <strong>{{ detail.title }}</strong>
      <dl>
        <dt>簽約時間</dt><dd>{{ timestamp(detail.signedAt) }}</dd>
        <dt>簽約教練</dt><dd>{{ detail.coachName || '—' }}</dd>
        <dt>簽署狀態</dt><dd>已簽署</dd>
        <dt>原建立時間</dt><dd>{{ timestamp(detail.createdAt) }}</dd>
        <dt>原更新時間</dt><dd>{{ timestamp(detail.updatedAt) }}</dd>
      </dl>
      <h3>會員簽名</h3>
      <svg v-if="ink" role="img" aria-label="會員簽名" :viewBox="ink.viewBox" fill="none" stroke="#1c1c1e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path v-for="(path, i) in ink.paths" :key="i" :d="path" />
      </svg>
      <p v-else>筆跡無法顯示</p>
      <h3>合約連結</h3>
      <template v-if="detail.linked">
        <NuxtLink v-if="detail.contract" :to="'/contracts/' + detail.contract.id">{{ detail.contract.contractNo }}</NuxtLink>
        <p v-else>已連結其他分店的合約</p>
        <p>連結理由：{{ detail.linkReason }}</p>
      </template>
      <label v-else-if="contracts.length" class="field">選擇合約
        <select v-model="contractId" class="select" :disabled="saving">
          <option value="">請選擇合約</option>
          <option v-for="c in contracts" :key="c.id" :value="c.id">
            {{ c.contractNo }} · {{ c.plan?.name || '—' }} · {{ c.startDate }}<template v-if="c.soldCounts != null"> · {{ c.soldCounts }} 堂</template>
          </option>
        </select>
      </label>
      <p v-else>這位會員沒有可連結的合約</p>
      <label v-if="detail.linked || contracts.length" class="field">{{ detail.linked ? '解除理由' : '連結理由' }}
        <textarea v-model="reason" class="input" rows="2" maxlength="500" required :disabled="saving" />
      </label>
      <h3>合約原文</h3>
      <article>{{ detail.content }}</article>
    </div>
    <p v-else-if="error" role="alert">{{ error }}</p>
    <p v-else role="status">載入中…</p>
    <template #footer>
      <div v-if="selected" class="actions">
        <p v-if="error && detail" role="alert">{{ error }}</p>
        <small class="muted">文件編號：{{ selected.id }}</small>
        <button class="btn btn-secondary" :disabled="saving" @click="close">關閉</button>
        <button v-if="detail && (detail.linked || contracts.length)" class="btn btn-primary" :disabled="!canSave" @click="save">
          {{ detail.linked ? '解除連結' : '連結合約' }}
        </button>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.history { margin-top: 28px; }
h2 { font-size: 22px; font-weight: 600; }
.muted, dt { color: var(--color-text-secondary); font-size: 14px; }
ul { list-style: none; padding: 0; margin-top: 12px; }
li, .actions { display: flex; align-items: center; gap: 10px; }
li { padding: 16px; }
li + li { border-top: 1px solid var(--color-border); }
li div, small { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.document { overflow-wrap: anywhere; line-height: 1.6; }
dl { margin-top: 8px; display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; }
dd { margin: 0; font-variant-numeric: tabular-nums; }
h3 { font-size: 16px; margin: 20px 0 8px; }
svg { display: block; width: 100%; height: 120px; background: white; border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.field { margin-top: 10px; min-width: 0; }
textarea { height: auto; resize: vertical; }
article { white-space: pre-wrap; overflow-wrap: anywhere; }
[role=alert] { color: var(--color-error-ink); }
.actions { width: 100%; justify-content: flex-end; flex-wrap: wrap; }
.actions p { flex-basis: 100%; overflow-wrap: anywhere; }
small.muted { font-size: 12px; }
@media (max-width: 560px) {
  small { flex-basis: 100%; }
  li { padding: 12px; gap: 8px; }
}
</style>
