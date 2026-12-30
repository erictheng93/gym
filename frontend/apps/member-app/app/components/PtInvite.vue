<script setup lang="ts">
import { PT_SIZES, useMemberPt, type PtGroup } from '../composables/useMemberPt'
import { extractErrorMessage } from '../utils/apiHelpers'
import { ptInviteId } from '../utils/ptInvite'
import PtInviteLink from './PtInviteLink.vue'

const emit = defineEmits<{ joined: [] }>()
const route = useRoute()
const router = useRouter()
const pt = useMemberPt()
const id = computed(() => ptInviteId(route.query.join))
const group = ref<PtGroup>()
const joining = ref(false)
const error = ref('')
const started = ref(false)

watch(id, async (value, _, onCleanup) => {
  group.value = undefined
  error.value = ''
  started.value = false
  if (!value) return
  let active = true
  let timer: ReturnType<typeof setTimeout>
  onCleanup(() => { active = false; clearTimeout(timer) })
  try {
    const data = await pt.group(value)
    if (!active) return
    group.value = data
    const start = Date.parse(data.sessionDate + 'T' + data.startTime + '+08:00')
    function checkStart() {
      const delay = start - Date.now()
      if (delay <= 0) started.value = true
      else timer = setTimeout(checkStart, Math.min(delay, 2_147_483_647))
    }
    checkStart()
  } catch (cause) {
    if (active) error.value = extractErrorMessage(cause, '無法載入這堂課，請稍後再試')
  }
}, { immediate: true })

const unavailable = computed(() => {
  if (group.value?.joined) return '您已在這堂課的名單內'
  if (started.value) return '這堂課已開始'
  if (group.value && group.value.groupCount >= group.value.groupSize) return '這堂課已額滿'
  return ''
})

function close() {
  const query = { ...route.query }
  delete query.join
  delete query.openExternalBrowser
  return router.replace({ query })
}

async function join() {
  const current = id.value
  if (!current || !group.value || unavailable.value || joining.value) return
  joining.value = true
  error.value = ''
  try {
    await pt.join(current)
    emit('joined')
    if (current === id.value) await close()
  } catch (cause) {
    if (current !== id.value) return
    const code = (cause as { data?: { code?: string } })?.data?.code
    if (code && ['GROUP_FULL', 'GROUP_STARTED', 'ALREADY_JOINED', 'GROUP_NOT_FOUND'].includes(code)) {
      group.value = undefined
    }
    error.value = extractErrorMessage(cause, '加入失敗，請稍後再試')
  } finally {
    joining.value = false
  }
}
</script>

<template>
  <section v-if="id" class="card invite" aria-labelledby="invite-title">
    <header>
      <h2 id="invite-title">小班課邀請</h2>
      <button type="button" class="btn btn-tinted-gray" :disabled="joining" @click="close">關閉</button>
    </header>
    <p v-if="!group && !error" role="status">載入中…</p>
    <template v-if="group">
      <strong>{{ PT_SIZES[group.groupSize - 1] }} · {{ group.coachName }} · {{ group.branchName }}</strong>
      <p>{{ group.sessionDate }} · {{ group.startTime.slice(0, 5) }} – {{ group.endTime.slice(0, 5) }}</p>
      <p v-if="unavailable" role="status">{{ unavailable }}</p>
      <template v-else>
        <p>剩餘 {{ group.groupSize - group.groupCount }} 個名額，加入後將從您的套票預留 1 堂。</p>
        <button type="button" class="btn btn-primary" :disabled="joining" @click="join">{{ joining ? '加入中…' : '確認加入' }}</button>
      </template>
    </template>
    <p v-if="error" role="alert" class="alert alert--error">{{ error }}</p>
    <PtInviteLink :key="id" :group-id="id" />
  </section>
</template>

<style scoped>
.invite { padding: 16px; display: grid; gap: 10px; margin-bottom: 20px; overflow-wrap: anywhere; }
header { display: flex; justify-content: space-between; align-items: center; }
h2 { font-size: 21px; }
.btn { min-height: 44px; }
.invite > p:not([role]) { color: var(--color-text-secondary); }
</style>
