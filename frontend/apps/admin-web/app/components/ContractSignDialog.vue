<script setup lang="ts">
import type { ContractTerms } from '~/composables/useContracts'
import { toLocalDateString } from '@gym-nexus/shared/utils'

const props = defineProps<{ contractId: string; memberId: string }>()
const emit = defineEmits<{ signed: []; close: [] }>()
const { getContractTerms, signContract } = useContracts()
const { updateMember } = useMembers()
const { user } = useAuth()
const document = ref<ContractTerms | null>(null)
const terms = computed(() => document.value?.terms)
const guardianRequired = computed(() => document.value?.guardianRequired)
const busy = ref(false)
const error = ref('')
const readFailed = ref(false)
const birthday = ref('')
const summary = ref<HTMLElement>()
const accepted = ref(false)
const member = ref('')
const representative = ref('')
const guardian = reactive({ name: '', phone: '', image: '' })
const padsKey = ref(0)

const missing = computed(() => {
  if (!accepted.value) return '請先閱讀並勾選同意條款'
  if (!member.value) return '請會員簽名'
  if (guardianRequired.value) {
    if (!guardian.name.trim()) return '請填寫法定代理人姓名'
    if (!guardian.phone.trim()) return '請填寫法定代理人電話'
    if (!guardian.image) return '請法定代理人簽名'
  }
  return representative.value ? '' : '請健身房代表簽名'
})

async function readTerms() {
  const next = await getContractTerms(props.contractId)
  readFailed.value = !next
  if (!next) return
  const changed = document.value && (terms.value?.digest !== next.terms?.digest || guardianRequired.value !== next.guardianRequired)
  document.value = next
  if (changed) {
    accepted.value = false
    member.value = representative.value = guardian.image = ''
    padsKey.value++
    await nextTick()
    summary.value?.focus()
  }
}

async function load(saveBirthday = false) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (saveBirthday && !await updateMember(props.memberId, { birthday: birthday.value })) return
    await readTerms()
  } finally {
    busy.value = false
  }
}
onMounted(() => load())

async function save() {
  if (busy.value || readFailed.value || missing.value || !terms.value || guardianRequired.value == null) return
  busy.value = true
  error.value = ''
  try {
    const result = await signContract(props.contractId, {
      termsAccepted: true, termsDigest: terms.value.digest,
      image: member.value, representativeImage: representative.value,
      ...(guardianRequired.value && { guardian: { ...guardian } })
    })
    if (result.ok) {
      emit('signed')
      return
    }
    error.value = result.error
    if (result.status === 400 || result.status === 409) await readTerms()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AppModal :model-value="true" :dismissible="false" title="合約簽署" max-width="lg">
    <div class="signing">
      <p v-if="!document && busy" role="status">載入合約中…</p>
      <template v-else-if="document && !terms">
        <p>尚未設定合約範本，請管理員先完成設定。</p>
        <NuxtLink v-if="user?.role === 'admin'" to="/admin/contract-templates">前往合約範本</NuxtLink>
      </template>
      <form v-else-if="guardianRequired === null" @submit.prevent="load(true)">
        <label class="field">
          <span class="field__label">會員生日</span>
          <input v-model="birthday" type="date" class="input" required :max="toLocalDateString()" :disabled="busy">
          <span class="field__hint">請先補上生日，以確認是否需要法定代理人一起簽名。</span>
        </label>
        <button class="btn btn-primary" :disabled="!birthday || busy">{{ busy ? '儲存中…' : '儲存生日' }}</button>
      </form>
      <template v-else-if="terms">
        <h3 ref="summary" class="title-3" tabindex="-1">合約摘要</h3>
        <dl>
          <template v-for="row in terms.summary" :key="row.label">
            <dt>{{ row.label }}</dt>
            <dd>{{ row.value }}</dd>
          </template>
        </dl>
        <h3 class="title-3">{{ terms.name }} · 第 {{ terms.version }} 版</h3>
        <p class="terms">{{ terms.text }}</p>
        <div :key="padsKey" class="signatures" :inert="busy || readFailed">
          <label class="consent"><input v-model="accepted" type="checkbox">已閱讀並同意以上條款</label>
          <h3 class="title-3">會員簽名</h3>
          <SignaturePad v-model="member" />
          <template v-if="guardianRequired">
            <label class="field">法定代理人姓名<input v-model="guardian.name" type="text" class="input" maxlength="100"></label>
            <label class="field">法定代理人電話<input v-model="guardian.phone" type="tel" class="input" maxlength="50"></label>
            <h3 class="title-3">法定代理人簽名</h3>
            <SignaturePad v-model="guardian.image" />
          </template>
          <h3 class="title-3">健身房代表簽名</h3>
          <SignaturePad v-model="representative" />
        </div>
      </template>
    </div>
    <template #footer>
      <div class="actions">
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-if="readFailed" role="alert">無法載入條款，請重新載入。</p>
        <p v-else-if="terms && guardianRequired != null && missing" role="status">{{ missing }}</p>
        <div class="buttons">
          <button class="btn btn-secondary" :disabled="busy" @click="emit('close')">取消</button>
          <button v-if="readFailed" class="btn btn-primary" :disabled="busy" @click="load()">重新載入</button>
          <button
            v-else-if="terms && guardianRequired != null" class="btn btn-primary" data-testid="save-signature"
            :disabled="busy || !!missing" @click="save"
          >
            {{ busy ? '儲存中…' : '儲存簽名' }}
          </button>
        </div>
      </div>
    </template>
  </AppModal>
</template>

<style scoped>
.signing, .signatures, form { display: flex; flex-direction: column; gap: 16px; overflow-wrap: anywhere; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 8px 16px; margin: 0; font-size: var(--fs-callout); }
dt, [role="status"] { color: var(--color-text-secondary); }
dd { margin: 0; }
.terms { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.8; }
.consent, .buttons { display: flex; align-items: center; gap: 10px; }
.consent { padding: 12px; border-radius: var(--radius-md); background: var(--color-bg-tertiary); cursor: pointer; }
.consent input { width: 20px; height: 20px; flex-shrink: 0; }
.actions { width: 100%; font-size: var(--fs-footnote); overflow-wrap: anywhere; }
.actions p { margin-bottom: 8px; }
.buttons { justify-content: flex-end; }
[role="alert"] { color: var(--color-error-ink); }
</style>
