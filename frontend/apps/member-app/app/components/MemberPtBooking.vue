<script setup lang="ts">
import { taipeiDate } from '@gym-nexus/shared/utils'
import { extractErrorMessage } from '../utils/apiHelpers'
import { PT_SIZES, useMemberPt, type PtCoach, type PtSlot } from '../composables/useMemberPt'

const props = defineProps<{ availabilityRevision?: number }>()
const emit = defineEmits<{ booked: [] }>()
const pt = useMemberPt()
const { contracts, fetchContracts } = useMemberContracts()
const today = taipeiDate.format(new Date())
const coaches = ref<PtCoach[]>([])
const coachId = ref('')
const sessionDate = ref(today)
const startTime = ref('')
const contractId = ref('')
const slots = ref<PtSlot[]>([])
const loading = ref(true)
const slotsLoading = ref(false)
const submitting = ref(false)
const error = ref('')
const availableContracts = computed(() => contracts.value.filter(c =>
  c.status === 'ACTIVE' && c.planType === 'COUNT_BASED' && (c.availableCounts ?? 0) > 0 && c.endDate >= today))
const dayContracts = computed(() => availableContracts.value.filter(c => c.startDate <= sessionDate.value && c.endDate >= sessionDate.value))

const selectedSize = ref<number>()
const groupSize = computed(() => {
  const size = dayContracts.value[0]?.groupSize
  return selectedSize.value ?? (size && dayContracts.value.every(c => c.groupSize === size) ? size : 1)
})

onMounted(async () => {
  try {
    const [rows, loaded] = await Promise.all([pt.coaches(), fetchContracts()])
    if (!loaded) throw new Error('無法載入合約')
    coaches.value = rows
  } catch (cause) {
    error.value = extractErrorMessage(cause, '無法載入教練或合約')
  } finally {
    loading.value = false
  }
})

let latest = 0
async function fetchSlots() {
  const version = ++latest
  slotsLoading.value = false
  slots.value = []
  startTime.value = ''
  contractId.value = ''
  if (!coachId.value || !sessionDate.value || !dayContracts.value.length) return
  slotsLoading.value = true
  try {
    const rows = await pt.slots(coachId.value, sessionDate.value)
    if (version === latest) slots.value = rows
  } catch (cause) {
    if (version === latest) error.value = extractErrorMessage(cause, '無法載入教練時段')
  } finally {
    if (version === latest) slotsLoading.value = false
  }
}
watch([coachId, sessionDate, () => props.availabilityRevision, () => dayContracts.value.length > 0], () => { error.value = ''; void fetchSlots() })

async function confirmBooking() {
  const selected = slots.value.find(slot => slot.startTime === startTime.value)
  if (submitting.value || !selected || !dayContracts.value.length) return
  submitting.value = true
  error.value = ''
  try {
    await pt.book({ coachId: coachId.value, sessionDate: sessionDate.value, startTime: selected.startTime, slotRevision: selected.slotRevision,
      ...(groupSize.value > 1 && { groupSize: groupSize.value }),
      ...(contractId.value && { contractId: contractId.value }) })
    emit('booked')
  } catch (cause) {
    error.value = extractErrorMessage(cause, '預約失敗')
  } finally {
    await fetchSlots()
    submitting.value = false
  }
}
</script>

<template>
  <section class="card pt-booking" aria-labelledby="pt-heading">
    <h2 id="pt-heading">預約教練課</h2>
    <p v-if="loading" role="status">載入中...</p>
    <p v-if="error" class="alert alert--error" role="alert">{{ error }}</p>
    <template v-if="!loading">
      <p v-if="!availableContracts.length && !error">需要有效的計次合約才能預約教練課 <NuxtLink to="/plans" class="pt-next">瀏覽方案</NuxtLink></p>
      <p v-else-if="availableContracts.length && !coaches.length && !error">目前沒有可預約的教練 <NuxtLink to="/profile/support" class="pt-next">聯絡客服</NuxtLink></p>
      <form v-else-if="availableContracts.length && coaches.length" @submit.prevent="confirmBooking">
        <fieldset :disabled="submitting">
          <div class="pt-size">
            上課人數
            <div class="segmented" role="group" aria-label="上課人數">
              <button
                v-for="(label, index) in PT_SIZES" :key="label" type="button"
                :aria-pressed="groupSize === index + 1" @click="selectedSize = index + 1"
              >
                {{ label }}
              </button>
            </div>
          </div>
          <label>教練
            <select v-model="coachId" class="input" required><option value="" disabled>選擇教練</option>
              <option v-for="coach in coaches" :key="coach.id" :value="coach.id">{{ coach.name }}</option>
            </select>
          </label>
          <label v-if="coachId">上課日期<input v-model="sessionDate" class="input" type="date" :min="today" required></label>
          <template v-if="coachId && sessionDate">
            <p v-if="!dayContracts.length">這個日期沒有適用的計次合約</p>
            <p v-else-if="slotsLoading" role="status">載入時段中...</p>
            <p v-else-if="!slots.length && !error">當日沒有可預約的時段</p>
            <label v-else-if="slots.length">開始時間（每堂 60 分鐘）
              <select v-model="startTime" class="input" required><option value="" disabled>選擇時段</option>
                <option v-for="slot in slots" :key="slot.startTime" :value="slot.startTime">{{ slot.startTime }} · {{ slot.branchName }}</option>
              </select>
            </label>
          </template>
          <template v-if="startTime">
            <label>扣堂合約
              <select v-model="contractId" class="input"><option value="">自動選擇</option>
                <option v-for="c in dayContracts" :key="c.id" :value="c.id">{{ c.planName }} · {{ c.contractNo }} · 剩 {{ c.availableCounts }} 堂</option>
              </select>
            </label>
            <button class="btn btn-primary" type="submit">{{ submitting ? '預約中...' : '確認預約教練課' }}</button>
          </template>
        </fieldset>
      </form>
    </template>
  </section>
</template>

<style scoped>
.pt-booking { margin-bottom: 20px; padding: 20px; }
.pt-booking h2 { font-size: 21px; margin-bottom: 12px; }
.pt-booking fieldset { min-width: 0; border: 0; margin: 0; padding: 0; display: grid; gap: 14px; }
.pt-booking label, .pt-size { min-width: 0; display: grid; gap: 6px; }
.pt-size button { flex: 1; min-height: 44px; padding: 0 2px; }
.pt-next { display: inline-flex; align-items: center; min-height: 44px; margin-left: 8px; color: var(--color-accent); font-weight: 600; text-decoration: none; }
</style>
