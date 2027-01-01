<script setup lang="ts">
/**
 * Staff booking for one session: find a member, pick one of their ACTIVE contracts
 * (or let the booking service choose), POST /api/bookings.
 */
import { useFetch } from '~/composables/core/useFetch'
import type { ApiMember } from '~/composables/useMembers'
import { NO_VALID_CONTRACT } from '~/composables/useClassBookings'
import type { ApiClassSession } from '~/composables/useClasses'

const props = defineProps<{ session: ApiClassSession; className: string; nonCancellable?: boolean }>()
const emit = defineEmits<{ booked: []; close: [] }>()

interface MemberContract {
  id: string
  contractNo: string
  status: string
  remainingCounts: number | null
  plan: { id: string | null; name: string | null; planType: string | null; includesGroupClasses: boolean } | null
}

const { apiFetch } = useFetch()
const { bookSession, canOverrideBooking } = useClassBookings()
const toast = useToast()

const query = ref('')
const results = ref<ApiMember[]>([])
const selected = ref<ApiMember | null>(null)
const contracts = ref<MemberContract[]>([])
const contractId = ref('')
const searching = ref(false)
const submitting = ref(false)
const informed = ref(false)
// Manager+ exception path, offered only after the backend refused for lack of a valid contract
const needsOverride = ref(false)
const overrideReason = ref('')
const reasonValid = computed(() => {
  const length = overrideReason.value.trim().length
  return length >= 2 && length <= 200
})

const search = async () => {
  const term = query.value.trim()
  if (!term) return
  searching.value = true
  try {
    const response = await apiFetch<ApiMember[]>('/members', { params: { search: term, limit: 10, status: 'ACTIVE' } })
    results.value = response.data ?? []
  } catch {
    toast.error('搜尋會員失敗')
  } finally {
    searching.value = false
  }
}

// Bumped on every member (de)selection: a contracts answer for an earlier pick is dropped,
// so member A's late response can never fill member B's contract options
let contractsRequest = 0
const loadingContracts = ref(false)

const resetSelection = () => {
  contractsRequest++
  contracts.value = []
  contractId.value = ''
  informed.value = false
  loadingContracts.value = false
  needsOverride.value = false
  overrideReason.value = ''
}

const clearMember = () => {
  resetSelection()
  selected.value = null
}

const selectMember = async (member: ApiMember) => {
  resetSelection()
  selected.value = member
  const request = contractsRequest
  loadingContracts.value = true
  try {
    const response = await apiFetch<MemberContract[]>(`/members/${member.id}/contracts`)
    if (request !== contractsRequest) return
    contracts.value = (response.data ?? []).filter(c => c.status === 'ACTIVE' && (c.plan?.includesGroupClasses || c.plan?.planType === 'COUNT_BASED'))
  } catch {
    if (request !== contractsRequest) return
    contracts.value = []
    toast.error('載入會員合約失敗')
  } finally {
    if (request === contractsRequest) loadingContracts.value = false
  }
}

const submit = async (override = false) => {
  if (!selected.value || loadingContracts.value || submitting.value) return
  if (override && !reasonValid.value) return
  submitting.value = true
  try {
    const result = await bookSession({
      sessionId: props.session.id,
      memberId: selected.value.id,
      ...(props.nonCancellable ? { acceptNonCancellable: informed.value } : {}),
      ...(override
        ? { override: { reason: overrideReason.value.trim() } }
        : { contractId: contractId.value || null })
    })
    if (!result.ok) {
      if (!override && result.code === NO_VALID_CONTRACT && canOverrideBooking.value) {
        needsOverride.value = true
        return
      }
      toast.error(result.error)
      return
    }
    toast.success(result.data.message)
    emit('booked')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="book-panel">
    <div class="panel-header">
      <h4>預約：{{ className }} · {{ session.sessionDate }} {{ session.startTime.slice(0, 5) }}</h4>
      <button type="button" class="btn btn-ghost btn-small" @click="emit('close')">關閉</button>
    </div>

    <form class="search-row" @submit.prevent="search">
      <input v-model="query" type="text" class="input" placeholder="會員姓名、編號或電話" />
      <button type="submit" class="btn btn-secondary btn-small" :disabled="searching">{{ searching ? '搜尋中…' : '搜尋' }}</button>
    </form>

    <ul v-if="results.length && !selected" class="member-results">
      <li v-for="member in results" :key="member.id">
        <button type="button" class="member-option" @click="selectMember(member)">
          <span>{{ member.fullName }}</span>
          <span class="text-tertiary">{{ member.memberCode }} · {{ member.phone }}</span>
        </button>
      </li>
    </ul>

    <div v-if="selected" class="selected-member">
      <div class="member-chip">
        <span class="avatar avatar--lavender" aria-hidden="true">{{ selected.fullName.slice(0, 1) }}</span>
        <span class="member-chip__main">
          <strong>{{ selected.fullName }}</strong>
          <span class="mono">{{ selected.memberCode }}</span>
        </span>
        <button type="button" class="btn btn-ghost btn-small" @click="clearMember">更換會員</button>
      </div>
      <label class="contract-label field__label">
        預約合約
        <select v-model="contractId" class="select" :disabled="loadingContracts">
          <option value="">{{ loadingContracts ? '載入合約中…' : '自動選擇有效合約' }}</option>
          <option v-for="c in contracts" :key="c.id" :value="c.id">
            {{ c.contractNo }} · {{ c.plan?.name ?? '—' }}{{ c.plan?.planType !== 'COUNT_BASED' && c.plan?.includesGroupClasses ? '（團課免扣堂）' : c.remainingCounts !== null ? `（剩 ${c.remainingCounts} 堂）` : '' }}
          </option>
        </select>
      </label>
      <label v-if="nonCancellable" class="informed"><input v-model="informed" type="checkbox"> 已告知會員：此課程報名後不可取消</label>
      <button v-if="!needsOverride" type="button" class="btn btn-primary btn-small" :disabled="submitting || loadingContracts || (nonCancellable && !informed)" @click="submit(false)">
        {{ submitting ? '預約中…' : '確認預約' }}
      </button>

      <div v-if="needsOverride" class="override-box" data-testid="booking-override">
        <p class="override-title">此會員沒有有效合約</p>
        <p class="override-hint">主管可建立「例外預約（體驗/補課）」：不綁定合約、到課時不扣堂，原因與核准人會留下紀錄。</p>
        <label class="contract-label field__label">
          例外原因（必填）
          <input v-model="overrideReason" type="text" class="input" maxlength="200" placeholder="例如：體驗課、補課" />
        </label>
        <div class="override-actions">
          <button type="button" class="btn btn-primary btn-small" :disabled="submitting || loadingContracts || !reasonValid || (nonCancellable && !informed)" @click="submit(true)">
            {{ submitting ? '預約中…' : '例外預約（體驗/補課）' }}
          </button>
          <button type="button" class="btn btn-ghost btn-small" @click="needsOverride = false">取消</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.informed { display: flex; align-items: center; gap: 8px; min-height: 44px; font-size: 14px; }
.book-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
  padding: var(--space-md) var(--space-lg);
  background: var(--color-bg-quaternary);
  border-radius: var(--radius-lg);
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-md);
}

.panel-header h4 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.search-row {
  display: flex;
  gap: var(--space-sm);
}

.search-row .input {
  flex: 1;
}

.member-results {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.member-option {
  width: 100%;
  min-height: 44px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-md);
  padding: var(--space-sm) var(--space-md);
  background: var(--color-bg-primary);
  border: none;
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: 14px;
  color: var(--color-text-primary);
  transition: background var(--duration-fast) var(--ease-out);
}

.member-option:hover {
  background: var(--color-accent-light);
}

.selected-member {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  font-size: 14px;
}

.member-chip {
  display: flex;
  align-items: center;
  gap: 12px;
}

.member-chip__main {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}

.mono {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--color-text-secondary);
}

.contract-label {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.override-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  padding: var(--space-md);
  background: var(--color-bg-primary);
  border-radius: var(--radius-lg);
}

.override-title {
  font-weight: 600;
  color: var(--color-warning-ink);
}

.override-hint {
  font-size: 13px;
  color: var(--color-text-secondary);
}

.override-actions {
  display: flex;
  gap: var(--space-sm);
}
</style>
