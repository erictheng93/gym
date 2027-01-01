<script lang="ts">
import { STATUS } from '~/constants'

const checkinTimeFormatter = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit' })

const MEMBER_STATUS_CLASS_MAP: Record<string, string> = {
  ACTIVE: 'badge-success',
  active: 'badge-success',
  EXPIRED: 'badge-error',
  SUSPENDED: 'badge-error',
  BANNED: 'badge-error',
  INACTIVE: '', // base .badge is the neutral grey pill
  PAUSED: 'badge-warning'
}

const MEMBER_STATUS_LABEL_MAP: Record<string, string> = {
  ACTIVE: STATUS.MEMBER.ACTIVE,
  active: STATUS.MEMBER.ACTIVE,
  EXPIRED: STATUS.MEMBER.EXPIRED,
  SUSPENDED: STATUS.MEMBER.SUSPENDED,
  BANNED: STATUS.MEMBER.BANNED,
  INACTIVE: STATUS.MEMBER.INACTIVE,
  PAUSED: STATUS.MEMBER.PAUSED
}

const ATTENDANCE_STATUS_CLASS_MAP: Record<string, string> = {
  PRESENT: 'badge-success',
  LATE: 'badge-warning',
  EARLY_LEAVE: 'badge-warning',
  ABSENT: 'badge-error',
  LEAVE: '',
  HOLIDAY: ''
}

const ATTENDANCE_STATUS_LABEL_MAP: Record<string, string> = {
  PRESENT: '正常',
  LATE: '遲到',
  EARLY_LEAVE: '早退',
  ABSENT: '缺勤',
  LEAVE: '請假',
  HOLIDAY: '休假'
}
</script>

<script setup lang="ts">
import { MESSAGES, PAGES, TIMING } from '~/constants'
import type { VerificationMethod } from '~/components/VerificationMethodSelector.vue'
import { useAttendance } from '~/composables/hr/useAttendance'
import { apiErrorMessage } from '~/utils/api-error'
import type { ApiMember } from '~/composables/useMembers'
import type { ActiveContract, MemberLookupRow } from '~/composables/useCheckin'

definePageMeta({
  middleware: 'auth'
})

// Tab state
const activeTab = ref<'member' | 'staff'>('member')

// Common data
const { fetchAllEmployees } = useEmployees()
const employees = ref<Awaited<ReturnType<typeof fetchAllEmployees>>>([])
const { currentEmployee } = useAuth()

// Member check-in composable
const {
  todayCheckins,
  todayCount: memberTodayCount,
  isLoading: checkinLoading,
  fetchTodayCheckins,
  performCheckin: doCheckin,
  lookupMembers,
  lookupMemberByCode,
  hasCheckedInToday,
  verifyQrCheckin
} = useCheckin()

// Staff attendance composable
const {
  todayAttendances,
  todayCount: staffTodayCount,
  isLoading: attendanceLoading,
  fetchTodayAttendances,
  getTodayAttendance,
  performCheckIn,
  performCheckOut
} = useAttendance()

// Verification method
const verificationMethod = ref<VerificationMethod>('MANUAL')

// Member check-in state
const searchQuery = ref('')
const memberResults = ref<MemberLookupRow[]>([])
const selectedMember = ref<Pick<ApiMember, 'id' | 'fullName' | 'memberCode'> & Partial<Omit<ApiMember, 'status'>> & { status?: string } | null>(null)
const selectedContract = ref<ActiveContract | null>(null)
const eligibilityError = ref(false)
// The server's reason for refusing the entry just attempted
const entryRefusal = ref('')
const memberBranch = ref<{ id: string; name: string } | null>(null)
const isCrossBranch = ref(false)
const isCheckinSuccess = ref(false)
const isProcessing = ref(false)
const isResolving = ref(false)
const errorMessage = ref('')
const alreadyCheckedIn = ref(false)
const lastCheckinResult = ref<{ remainingCounts?: number | null }>({})

// Staff attendance state
const employeeSearchQuery = ref('')
const selectedEmployee = ref<any>(null)
const todayAttendance = ref<any>(null)
const isAttendanceSuccess = ref(false)
const attendanceErrorMessage = ref('')

// Barcode scanner state
const isScannerActive = ref(false)
const scannerSupported = ref(false)
const videoRef = ref<HTMLVideoElement | null>(null)
let barcodeDetector: any = null
let scanInterval: NodeJS.Timeout | null = null
// Bumped by stopScanner: a start still waiting for the camera is then stale
let scannerRequest = 0

// QR code scanner state
const showQrScanner = ref(false)
const qrCheckinResult = ref<Awaited<ReturnType<typeof verifyQrCheckin>> | null>(null)

let checkinSuccessTimer: ReturnType<typeof setTimeout> | null = null
let attendanceSuccessTimer: ReturnType<typeof setTimeout> | null = null

// Names are snapshotted on success so the panel can never show someone selected afterwards
const checkinSuccessName = ref('')
const attendanceSuccessName = ref('')
// Bumped by every new member selection / scan: an older check-in must not touch the newer one
let memberSelection = 0

const dismissAttendanceSuccess = () => {
  if (attendanceSuccessTimer) clearTimeout(attendanceSuccessTimer)
  attendanceSuccessTimer = null
  isAttendanceSuccess.value = false
}

const resetCheckinSuccess = (name: string) => {
  if (checkinSuccessTimer) {
    clearTimeout(checkinSuccessTimer)
  }
  checkinSuccessName.value = name
  isCheckinSuccess.value = true
  checkinSuccessTimer = setTimeout(() => {
    isCheckinSuccess.value = false
    selectedMember.value = null
    selectedContract.value = null
    memberBranch.value = null
    isCrossBranch.value = false
    alreadyCheckedIn.value = false
    qrCheckinResult.value = null
    lastCheckinResult.value = {}
    checkinSuccessTimer = null
  }, 3000)
}

const resetAttendanceSuccess = (name: string) => {
  if (attendanceSuccessTimer) {
    clearTimeout(attendanceSuccessTimer)
  }
  attendanceSuccessName.value = name
  isAttendanceSuccess.value = true
  attendanceSuccessTimer = setTimeout(() => {
    isAttendanceSuccess.value = false
    selectedEmployee.value = null
    todayAttendance.value = null
    attendanceSuccessTimer = null
  }, 3000)
}

onMounted(async () => {
  await Promise.all([
    fetchAllEmployees().then(rows => { employees.value = rows }),
    fetchTodayCheckins(currentEmployee.value?.branch_id || undefined),
    fetchTodayAttendances(currentEmployee.value?.branch_id || undefined)
  ])

  // Check if Barcode Detection API is supported
  if ('BarcodeDetector' in window) {
    scannerSupported.value = true
  }
})

onUnmounted(() => {
  stopScanner()
  clearTimeout(memberSearchTimer)
  if (checkinSuccessTimer) {
    clearTimeout(checkinSuccessTimer)
    checkinSuccessTimer = null
  }
  if (attendanceSuccessTimer) {
    clearTimeout(attendanceSuccessTimer)
    attendanceSuccessTimer = null
  }
})

// ============================================
// MEMBER CHECK-IN FUNCTIONS
// ============================================

// Server-side search (name, member code, phone, email), debounced
let memberSearchTimer: ReturnType<typeof setTimeout> | undefined
let memberSearchSeq = 0
watch(searchQuery, (query) => {
  clearTimeout(memberSearchTimer)
  if (!query.trim()) {
    memberResults.value = []
    return
  }
  memberSearchTimer = setTimeout(async () => {
    const seq = ++memberSearchSeq
    const rows = await lookupMembers(query, 5)
    // ignore a slower, older response
    if (seq === memberSearchSeq && searchQuery.value === query) memberResults.value = rows
  }, TIMING.DEBOUNCE)
})

const contractRefusal = ref<'paused' | 'expired' | null>(null)

const clearSelectedMember = () => {
  memberSelection++
  if (checkinSuccessTimer) clearTimeout(checkinSuccessTimer)
  checkinSuccessTimer = null
  isCheckinSuccess.value = false
  qrCheckinResult.value = null
  lastCheckinResult.value = {}
  selectedMember.value = null
  eligibilityError.value = false
  entryRefusal.value = ''
  selectedContract.value = null
  contractRefusal.value = null
  memberBranch.value = null
  isCrossBranch.value = false
  alreadyCheckedIn.value = false
}

const selectMember = async (member: MemberLookupRow) => {
  clearSelectedMember()
  selectedMember.value = member
  searchQuery.value = ''
  memberResults.value = []
  errorMessage.value = ''

  memberBranch.value = { id: member.branchId, name: member.branchName }

  // Check if cross-branch
  const currentBranchId = currentEmployee.value?.branch_id
  if (currentBranchId && member.branchId && member.branchId !== currentBranchId) {
    isCrossBranch.value = true
  }

  // The lookup already carries the active contract (the member's contracts list is own-branch only)
  isResolving.value = true
  try {
    const checkedIn = await hasCheckedInToday(member.id, checkinBranchId(member))
    if (selectedMember.value?.id !== member.id) return
    alreadyCheckedIn.value = checkedIn
    selectedContract.value = member.contract
      ? { ...member.contract, exhausted: member.contract.plan?.planType === 'COUNT_BASED' && (member.contract.remainingCounts ?? 0) <= 0 }
      : null
    contractRefusal.value = member.contractRefusal
  } catch {
    if (selectedMember.value?.id === member.id) eligibilityError.value = true
  } finally {
    if (selectedMember.value?.id === member.id) isResolving.value = false
  }
}

/** The branch the entry is recorded at: the desk's branch, else the member's own */
const checkinBranchId = (member: { branchId?: string | null } | null) =>
  currentEmployee.value?.branch_id || member?.branchId || ''

const performMemberCheckin = async () => {
  if (isProcessing.value || !selectedMember.value) return

  isProcessing.value = true
  errorMessage.value = ''
  const member = selectedMember.value
  const selection = memberSelection

  try {
    // The backend re-validates the contract and the sessions left; on refusal performCheckin
    // has already shown its reason (e.g. 會員無有效合約 / 剩餘次數不足)
    const result = await doCheckin({
      memberId: member.id,
      branchId: checkinBranchId(member),
      contractId: selectedContract.value?.id,
      checkInMethod: verificationMethod.value === 'BARCODE' ? 'CARD' : 'MANUAL'
    })

    // Turn the panel red: a toast alone leaves "可以入場" on screen
    if ('refused' in result) {
      if (selection === memberSelection) entryRefusal.value = result.refused
      return
    }

    // Someone else was selected while the request was pending: only report the entry
    if (selection !== memberSelection) {
      if (result.alreadyCheckedIn) useToast().info(`${member.fullName} 今日已經入場過`)
      else useToast().success(`${member.fullName} ${MESSAGES.SUCCESS.CHECKIN}`)
      return
    }

    if (result.alreadyCheckedIn) {
      alreadyCheckedIn.value = true
      useToast().info('此會員今日已經入場過')
      return
    }

    lastCheckinResult.value = {
      remainingCounts: result.contract?.remainingCounts
    }

    useToast().success(MESSAGES.SUCCESS.CHECKIN)
    resetCheckinSuccess(member.fullName)
  } finally {
    isProcessing.value = false
  }
}

// ============================================
// STAFF ATTENDANCE FUNCTIONS
// ============================================

const filteredEmployees = computed(() => {
  if (!employeeSearchQuery.value) return []
  const query = employeeSearchQuery.value.toLowerCase()
  const results: any[] = []
  for (const e of employees.value) {
    if (
      e.fullName?.toLowerCase().includes(query) ||
      e.employeeCode?.toLowerCase().includes(query) ||
      e.phone?.includes(query)
    ) {
      results.push(e)
      if (results.length >= 5) break
    }
  }
  return results
})

const selectEmployee = async (employee: any) => {
  dismissAttendanceSuccess()
  selectedEmployee.value = employee
  employeeSearchQuery.value = ''
  attendanceErrorMessage.value = ''
  todayAttendance.value = null

  // Check today's attendance
  const attendance = await getTodayAttendance(employee.id)
  if (selectedEmployee.value?.id !== employee.id) return
  todayAttendance.value = attendance
}

const performStaffCheckIn = async () => {
  if (isProcessing.value || !selectedEmployee.value) return

  isProcessing.value = true
  attendanceErrorMessage.value = ''
  const employee = selectedEmployee.value

  try {
    const result = await performCheckIn({
      employeeId: employee.id,
      branchId: currentEmployee.value?.branch_id || undefined,
      checkType: 'REGULAR'
    })

    useToast().success('上班打卡成功')
    if (selectedEmployee.value?.id !== employee.id) return
    todayAttendance.value = result
    resetAttendanceSuccess(employee.fullName)
  } catch (error) {
    attendanceErrorMessage.value = '打卡失敗，請重試'
    console.error('Check-in failed:', error)
    useToast().error(apiErrorMessage(error, '上班打卡失敗，請稍後再試'))
  } finally {
    isProcessing.value = false
  }
}

const performStaffCheckOut = async () => {
  if (!todayAttendance.value?.id) return

  isProcessing.value = true
  attendanceErrorMessage.value = ''
  const employee = selectedEmployee.value

  try {
    const result = await performCheckOut(todayAttendance.value.id)
    useToast().success('下班打卡成功')
    if (selectedEmployee.value?.id !== employee.id) return
    todayAttendance.value = result
    resetAttendanceSuccess(employee.fullName)
  } catch (error) {
    attendanceErrorMessage.value = '打卡失敗，請重試'
    console.error('Check-out failed:', error)
    useToast().error(apiErrorMessage(error, '下班打卡失敗，請稍後再試'))
  } finally {
    isProcessing.value = false
  }
}

// ============================================
// SCANNER FUNCTIONS
// ============================================

const startScanner = async () => {
  if (!scannerSupported.value) {
    if (activeTab.value === 'member') {
      errorMessage.value = '您的瀏覽器不支援條碼掃描功能'
    } else {
      attendanceErrorMessage.value = '您的瀏覽器不支援條碼掃描功能'
    }
    return
  }

  const request = ++scannerRequest
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' }
    })
    const release = () => stream.getTracks().forEach(track => track.stop())
    if (request !== scannerRequest) return release()

    if (videoRef.value) {
      videoRef.value.srcObject = stream
      await videoRef.value.play()
    }
    if (request !== scannerRequest) return release()

    // @ts-expect-error - BarcodeDetector is experimental
    barcodeDetector = new window.BarcodeDetector({
      formats: ['code_128', 'code_39', 'ean_13', 'ean_8', 'qr_code']
    })

    isScannerActive.value = true

    // Start scanning
    let isDetecting = false
    scanInterval = setInterval(async () => {
      if (isDetecting || !videoRef.value || !barcodeDetector) return
      isDetecting = true
      try {
        const barcodes = await barcodeDetector.detect(videoRef.value)
        if (barcodes.length > 0) {
          const code = barcodes[0].rawValue
          handleScannedCode(code)
        }
      } catch {
        // Ignore detection errors
      } finally {
        isDetecting = false
      }
    }, 200)
  } catch (error) {
    if (request !== scannerRequest) return
    console.error('Failed to start scanner:', error)
    const errorMsg = '無法啟動相機，請檢查權限設定'
    if (activeTab.value === 'member') {
      errorMessage.value = errorMsg
    } else {
      attendanceErrorMessage.value = errorMsg
    }
    useToast().error(errorMsg)
  }
}

const stopScanner = () => {
  scannerRequest++
  if (scanInterval) {
    clearInterval(scanInterval)
    scanInterval = null
  }

  if (videoRef.value?.srcObject) {
    const stream = videoRef.value.srcObject as MediaStream
    stream.getTracks().forEach(track => track.stop())
    videoRef.value.srcObject = null
  }

  isScannerActive.value = false
}

const employeeCodeMap = computed(() => {
  const map = new Map<string, any>()
  for (const e of employees.value) {
    if (e.employeeCode) {
      map.set(e.employeeCode, e)
    }
  }
  return map
})

const handleScannedCode = async (code: string) => {
  stopScanner()
  // A new scan replaces a success panel still on screen
  if (isCheckinSuccess.value) clearSelectedMember()
  if (isAttendanceSuccess.value) {
    dismissAttendanceSuccess()
    selectedEmployee.value = null
    todayAttendance.value = null
  }

  if (activeTab.value === 'member') {
    const member = await lookupMemberByCode(code)
    if (member) {
      await selectMember(member)
    } else {
      errorMessage.value = `找不到會員編號: ${code}`
    }
  } else {
    const employee = employeeCodeMap.value.get(code)
    if (employee) {
      await selectEmployee(employee)
    } else {
      attendanceErrorMessage.value = `找不到員工編號: ${code}`
    }
  }
}

// QR Code scanner handlers (member only)
const handleQrScan = async (payload: string) => {
  showQrScanner.value = false
  isProcessing.value = true
  errorMessage.value = ''
  clearSelectedMember()
  const selection = memberSelection

  try {
    const result = await verifyQrCheckin({
      payload,
      branchId: currentEmployee.value?.branch_id || undefined
    })
    if (selection !== memberSelection) {
      // Someone else was selected while the request was pending: only report this scan
      if (!result.success) useToast().error(result.message)
      else if (result.alreadyCheckedIn) useToast().info(`${result.member.fullName} 今日已經入場過`)
      else useToast().success(`${result.member.fullName} ${MESSAGES.SUCCESS.CHECKIN}`)
      return
    }
    qrCheckinResult.value = result

    if (!result.success) {
      errorMessage.value = result.message
      return
    }

    selectedMember.value = result.member
    if (result.alreadyCheckedIn) {
      alreadyCheckedIn.value = true
      useToast().info('此會員今日已經入場過')
      return
    }

    lastCheckinResult.value = {
      remainingCounts: result.contract?.remainingCounts
    }
    useToast().success(MESSAGES.SUCCESS.CHECKIN)
    resetCheckinSuccess(result.member.fullName)
  } finally {
    isProcessing.value = false
  }
}

const handleQrScanError = (error: Error) => {
  showQrScanner.value = false
  errorMessage.value = error.message || '掃描器錯誤'
}

const handleVerificationMethodChange = (method: VerificationMethod) => {
  verificationMethod.value = method
  if (method === 'BARCODE') {
    startScanner()
  } else if (method === 'QR_CODE' && activeTab.value === 'member') {
    showQrScanner.value = true
  }
}

// Helper functions
const isCountBasedContract = computed(() => {
  return selectedContract.value?.plan?.planType === 'COUNT_BASED'
})

const formatTime = (iso: string) => {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return checkinTimeFormatter.format(date)
}

const getMemberStatusClass = (status: string) => {
  return MEMBER_STATUS_CLASS_MAP[status] || 'default'
}

const getMemberStatusLabel = (status: string) => {
  return MEMBER_STATUS_LABEL_MAP[status] || status
}

const getAttendanceStatusClass = (status: string) => {
  return ATTENDANCE_STATUS_CLASS_MAP[status] || 'default'
}

const getAttendanceStatusLabel = (status: string) => {
  return ATTENDANCE_STATUS_LABEL_MAP[status] || status
}

const canMemberCheckin = computed(() => {
  // The server checks whether today's roll call already used the final credit.
  if (eligibilityError.value || entryRefusal.value || selectedMember.value?.status?.toUpperCase() !== 'ACTIVE' || !selectedContract.value) return false
  return !alreadyCheckedIn.value
})

// Same wording as the backend refusal codes (check-ins.ts MEMBER_STATUS_REFUSALS)
const STATUS_REFUSALS: Record<string, { title: string, detail: string }> = {
  INACTIVE: { title: '會員尚未啟用', detail: '請先完成合約啟用，會員才能入場。' },
  EXPIRED: { title: '會員資格已到期', detail: '請先為會員續約。' },
  SUSPENDED: { title: '會員已被停權', detail: '停權期間無法入場，請洽店長。' },
  BANNED: { title: '會員已被封鎖', detail: '此會員已被列為拒絕往來，無法入場。' }
}

// Why the desk must refuse entry, shown large on the red panel
const memberRefusal = computed(() => {
  if (alreadyCheckedIn.value) return { title: '今日已入場', detail: '此會員今日已完成入場，不需重複登記。' }
  if (entryRefusal.value) return { title: entryRefusal.value, detail: '請重新搜尋並選取會員後再試。' }
  if (eligibilityError.value) return { title: '無法確認入場資格', detail: '請重新搜尋並選取會員後再試。' }
  const status = selectedMember.value?.status?.toUpperCase()
  if (status !== 'ACTIVE') return STATUS_REFUSALS[status ?? ''] ?? { title: '會員狀態無法入場', detail: '請確認此會員的資格是否有效。' }
  if (contractRefusal.value === 'paused') return { title: '合約已暫停', detail: '會員需恢復合約才能入場。' }
  if (contractRefusal.value === 'expired') return { title: '合約已過期', detail: '會員需續約才能入場。' }
  if (!selectedContract.value) return { title: '無有效合約', detail: '此會員目前沒有生效中的合約，系統不允許入場。' }
  return { title: '堂數已用完', detail: '此合約的剩餘堂數為 0，系統不允許入場。' }
})

const canStaffCheckIn = computed(() => {
  return selectedEmployee.value && !todayAttendance.value
})

const canStaffCheckOut = computed(() => {
  return todayAttendance.value && todayAttendance.value.check_in && !todayAttendance.value.check_out
})

const memberCheckinButtonText = computed(() => {
  if (alreadyCheckedIn.value) return '今日已入場'
  return PAGES.CHECKIN.CONFIRM_CHECKIN
})

const todayCountDisplay = computed(() => {
  return activeTab.value === 'member' ? memberTodayCount.value : staffTodayCount.value
})

const todayCountLabel = computed(() => {
  return activeTab.value === 'member' ? '今日入場' : '今日打卡'
})
</script>

<template>
  <div class="page checkin-page" :class="`theme-${activeTab}`">
    <header class="page-header rise">
      <div>
        <h1 class="page-header__title">{{ MESSAGES.NAV.CHECKIN }}</h1>
        <p class="page-header__subtitle">{{ PAGES.CHECKIN.DESCRIPTION }}</p>
      </div>
      <div class="page-header__actions">
        <div class="segmented seg-lg" role="group" aria-label="入場類型">
          <button type="button" :aria-pressed="activeTab === 'member'" @click="activeTab = 'member'">會員入場</button>
          <button type="button" :aria-pressed="activeTab === 'staff'" @click="activeTab = 'staff'">員工打卡</button>
        </div>
      </div>
    </header>

    <!-- QR Code Scanner Modal (Member only) - 使用 Lazy 前缀按需加載 -->
    <div v-if="showQrScanner && activeTab === 'member'" class="qr-scanner-overlay">
      <div class="qr-scanner-modal">
        <LazyQrScanner
          :auto-start="true"
          @scan="handleQrScan"
          @error="handleQrScanError"
          @close="showQrScanner = false"
        />
      </div>
    </div>

    <div class="bento">
      <div class="col span-8">
        <!-- Barcode scanner: v-show so videoRef exists before the stream is attached -->
        <section v-show="isScannerActive" class="card--ink scan rise" aria-label="條碼掃描">
          <div class="scan-h">
            <h3>掃描{{ activeTab === 'member' ? '會員' : '員工' }}條碼</h3>
            <button type="button" class="icon-btn icon-btn--sm scanner-close" aria-label="關閉" @click="stopScanner">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <div class="cam">
            <video ref="videoRef" class="cam__video" playsinline></video>
            <div class="shade"></div>
            <div class="corners"><i></i><i></i><i></i><i></i></div>
            <div class="beam"></div>
          </div>
          <p class="scan-hint">將條碼對準框內進行掃描</p>
          <p class="scan-sub">相機已啟用，辨識到條碼會自動帶入</p>
        </section>

        <!-- MEMBER CHECK-IN TAB -->
        <template v-if="activeTab === 'member'">
          <section class="card stage rise">
            <VerificationMethodSelector v-model="verificationMethod" color="green" @scan="handleVerificationMethodChange" />

            <div class="bigsearch">
              <svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
              </svg>
              <input
                v-model="searchQuery"
                type="text"
                aria-label="搜尋會員姓名、編號、手機或 Email"
                :placeholder="PAGES.CHECKIN.SEARCH_PLACEHOLDER"
                autofocus
                @keydown.enter="memberResults[0] && selectMember(memberResults[0])"
              />
            </div>
            <p class="hint">{{ PAGES.CHECKIN.SCAN_HINT }}；Enter 選取第一筆</p>

            <div v-if="memberResults.length > 0" class="rlist">
              <button v-for="member in memberResults" :key="member.id" type="button" class="rr" @click="selectMember(member)">
                <span class="avatar">{{ member.fullName?.[0] }}</span>
                <span class="rr__m">
                  <b>{{ member.fullName }}</b>
                  <small>{{ member.memberCode }}</small>
                </span>
                <span class="badge badge--dot" :class="getMemberStatusClass(member.status)">
                  {{ getMemberStatusLabel(member.status) }}
                </span>
              </button>
            </div>

            <div v-if="errorMessage" class="alert alert--error err" role="alert">
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              {{ errorMessage }}
            </div>
          </section>

          <!-- Success -->
          <section v-if="isCheckinSuccess" class="res res--ok res--done rise" role="status">
            <span class="res__icon">
              <svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
            </span>
            <div class="res__title">{{ MESSAGES.SUCCESS.CHECKIN }}</div>
            <div class="nm">{{ checkinSuccessName }}</div>
            <div v-if="lastCheckinResult.remainingCounts != null" class="chips-w">
              <span class="chipw">剩餘 {{ lastCheckinResult.remainingCounts }} 堂</span>
            </div>
          </section>

          <!-- A scanned QR is being verified: nobody is selected yet -->
          <section v-else-if="isProcessing && !selectedMember" class="res res--wait" role="status">
            <div class="res__top">
              <span class="res__icon"><span class="spinner"></span></span>
              <div class="res__title">確認入場中…</div>
            </div>
          </section>

          <!-- Result panel: the whole surface changes colour so the state reads from across the desk -->
          <section
            v-else-if="selectedMember"
            class="selected-preview res rise"
            :class="isResolving ? 'res--wait' : canMemberCheckin ? 'res--ok' : 'res--no'"
            :role="canMemberCheckin ? 'status' : 'alert'"
          >
            <div class="res__top">
              <span class="res__icon">
                <svg v-if="isResolving" xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" opacity=".25" /><path d="M21 12a9 9 0 0 0-9-9" /></svg>
                <svg v-else-if="canMemberCheckin" xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                <svg v-else xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
              </span>
              <div>
                <div class="res__title">{{ isResolving ? '確認合約中…' : canMemberCheckin ? (selectedContract?.exhausted ? '核對今日點名' : '可以入場') : '無法入場' }}</div>
                <div v-if="!isResolving" class="res__sub">
                  {{ canMemberCheckin ? (selectedContract?.exhausted ? '僅限已於本店點名扣堂的會員入場' : `合約有效${isCountBasedContract ? ' · 課程點名時扣堂' : ''}`) : '請引導會員至櫃檯處理' }}
                </div>
              </div>
            </div>

            <div class="res__who">
              <span class="av">{{ selectedMember.fullName?.[0] }}</span>
              <div>
                <h3>{{ selectedMember.fullName }}</h3>
                <small>{{ selectedMember.memberCode }}</small>
              </div>
              <span v-if="selectedMember.status" class="st">{{ getMemberStatusLabel(selectedMember.status) }}</span>
            </div>

            <template v-if="!isResolving">
              <div v-if="!canMemberCheckin" class="reason">
                {{ memberRefusal.title }}
                <small>{{ memberRefusal.detail }}</small>
              </div>

              <div v-if="isCrossBranch" class="res__warn cross-branch-warning">
                <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><path d="M12 9v4" /><path d="M12 17h.01" />
                </svg>
                <div>
                  跨店入場
                  <small>會員歸屬店：{{ memberBranch?.name || '未知' }}</small>
                </div>
              </div>

              <div v-if="alreadyCheckedIn" class="res__warn already-warning">
                <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><path d="M12 9v4" /><path d="M12 17h.01" />
                </svg>
                此會員今日已經入場過
              </div>

              <div class="res__grid">
                <div v-if="selectedContract" class="wide">
                  <span>有效合約</span>
                  <b class="contract-info">
                    {{ selectedContract.contractNo }}
                    <span v-if="selectedContract.plan?.name" class="plan-name">· {{ selectedContract.plan.name }}</span>
                  </b>
                </div>
                <div v-if="selectedContract && isCountBasedContract" class="big">
                  <span>剩餘堂數</span>
                  <b class="remaining-counts">{{ selectedContract.remainingCounts ?? 0 }} 堂</b>
                  <small v-if="!selectedContract.exhausted && (selectedContract.remainingCounts ?? 0) <= 3" class="low-warning">即將用完</small>
                </div>
              </div>

              <div class="res__acts">
                <button type="button" class="cx" @click="clearSelectedMember">
                  {{ canMemberCheckin ? MESSAGES.FORM.CANCEL : '取消，重新搜尋' }}
                </button>
                <button type="button" class="go" :disabled="!canMemberCheckin || isProcessing" @click="performMemberCheckin">
                  <span v-if="isProcessing" class="spinner"></span>
                  <svg v-else-if="canMemberCheckin" xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                  {{ memberCheckinButtonText }}
                </button>
              </div>
            </template>
          </section>
        </template>

        <!-- STAFF ATTENDANCE TAB -->
        <template v-else>
          <section class="card stage rise">
            <VerificationMethodSelector v-model="verificationMethod" color="indigo" @scan="handleVerificationMethodChange" />

            <div class="bigsearch bigsearch--staff">
              <svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
              </svg>
              <input
                v-model="employeeSearchQuery"
                type="text"
                aria-label="搜尋員工姓名、工號或手機"
                placeholder="搜尋員工姓名、工號或手機"
                @keydown.enter="filteredEmployees[0] && selectEmployee(filteredEmployees[0])"
              />
            </div>
            <p class="hint">選擇驗證方式或手動搜尋員工；Enter 選取第一筆</p>

            <div v-if="filteredEmployees.length > 0" class="rlist">
              <button v-for="employee in filteredEmployees" :key="employee.id" type="button" class="rr" @click="selectEmployee(employee)">
                <span class="avatar avatar--lavender">{{ employee.fullName?.[0] }}</span>
                <span class="rr__m">
                  <b>{{ employee.fullName }}</b>
                  <small>{{ employee.employeeCode }}</small>
                </span>
                <span class="badge">{{ employee.jobTitle?.name || '員工' }}</span>
              </button>
            </div>

            <div v-if="attendanceErrorMessage" class="alert alert--error err" role="alert">
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              {{ attendanceErrorMessage }}
            </div>
          </section>

          <section v-if="isAttendanceSuccess" class="res res--ok res--done rise" role="status">
            <span class="res__icon">
              <svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
            </span>
            <div class="res__title">打卡成功</div>
            <div class="nm">{{ attendanceSuccessName }}</div>
            <div v-if="todayAttendance" class="chips-w">
              <span class="chipw">{{ getAttendanceStatusLabel(todayAttendance.attendance_status) }}</span>
              <span v-if="todayAttendance.late_minutes > 0" class="chipw">遲到 {{ todayAttendance.late_minutes }} 分鐘</span>
            </div>
          </section>

          <section v-else-if="selectedEmployee" class="selected-preview staff rise">
            <h3 class="staff__h">員工打卡</h3>
            <div class="staff__who">
              <span class="av">{{ selectedEmployee.fullName?.[0] }}</span>
              <div>
                <b>{{ selectedEmployee.fullName }}</b>
                <small>{{ selectedEmployee.employeeCode }}{{ selectedEmployee.jobTitle?.name ? ` · ${selectedEmployee.jobTitle.name}` : '' }}</small>
              </div>
            </div>

            <div class="staff__grid">
              <div v-if="todayAttendance" class="wide">
                <span>今日打卡狀態</span>
                <b><span class="badge badge--dot" :class="getAttendanceStatusClass(todayAttendance.attendance_status)">{{ getAttendanceStatusLabel(todayAttendance.attendance_status) }}</span></b>
              </div>
              <div>
                <span>上班時間</span>
                <b>{{ todayAttendance?.check_in ? formatTime(todayAttendance.check_in) : '—' }}</b>
              </div>
              <div>
                <span>下班時間</span>
                <b>{{ todayAttendance?.check_out ? formatTime(todayAttendance.check_out) : '—' }}</b>
              </div>
              <div v-if="todayAttendance?.work_hours">
                <span>工作時數</span>
                <b>{{ todayAttendance.work_hours }} 小時</b>
              </div>
              <div v-if="todayAttendance?.late_minutes > 0">
                <span>遲到</span>
                <b>{{ todayAttendance.late_minutes }} 分鐘</b>
              </div>
              <div>
                <span>職位</span>
                <b>{{ selectedEmployee.jobTitle?.name || '—' }}</b>
              </div>
              <div>
                <span>{{ MESSAGES.FORM.PHONE }}</span>
                <b>{{ selectedEmployee.phone || '—' }}</b>
              </div>
            </div>

            <div class="row2">
              <button type="button" class="btn btn-tinted-gray" @click="selectedEmployee = null; todayAttendance = null">
                {{ MESSAGES.FORM.CANCEL }}
              </button>
              <button v-if="canStaffCheckIn" type="button" class="btn punch" :disabled="isProcessing" @click="performStaffCheckIn">
                <span v-if="isProcessing" class="spinner"></span>
                上班打卡
              </button>
              <button v-if="canStaffCheckOut" type="button" class="btn punch" :disabled="isProcessing" @click="performStaffCheckOut">
                <span v-if="isProcessing" class="spinner"></span>
                下班打卡
              </button>
            </div>
          </section>
        </template>
      </div>

      <!-- Today -->
      <aside class="card card-pad span-4 rise">
        <div class="today">
          <div>
            <p class="eyebrow">{{ todayCountLabel }}</p>
            <div class="display-number">{{ todayCountDisplay }}</div>
          </div>
          <span class="tag-live"><i></i>即時</span>
        </div>

        <div class="card__header today-h">
          <h2 class="card__title">{{ activeTab === 'member' ? PAGES.CHECKIN.TODAY_RECORDS : '今日打卡記錄' }}</h2>
        </div>

        <p v-if="(activeTab === 'member' && checkinLoading) || (activeTab === 'staff' && attendanceLoading)" class="muted">
          <span class="spinner"></span> 載入中...
        </p>
        <p v-else-if="activeTab === 'member' && todayCheckins.length === 0" class="muted">{{ PAGES.CHECKIN.NO_RECORDS }}</p>
        <p v-else-if="activeTab === 'staff' && todayAttendances.length === 0" class="muted">今日尚無打卡記錄</p>
        <div v-else-if="activeTab === 'member'" class="records">
          <div v-for="checkin in todayCheckins" :key="checkin.id" class="list-row rec">
            <span class="avatar">{{ checkin.member?.fullName?.[0] }}</span>
            <span class="list-row__main">
              <span class="list-row__title">{{ checkin.member?.fullName }}</span>
              <span class="list-row__sub mono">{{ checkin.member?.memberCode }}</span>
            </span>
            <span class="tm">{{ formatTime(checkin.time) }}</span>
          </div>
        </div>
        <div v-else class="records">
          <div v-for="att in todayAttendances" :key="att.id" class="list-row rec">
            <span class="avatar avatar--lavender">{{ att.employee?.full_name?.[0] }}</span>
            <span class="list-row__main">
              <span class="list-row__title">{{ att.employee?.full_name }}</span>
              <span class="list-row__sub mono">{{ att.employee?.employee_code }}</span>
              <span v-if="att.check_in" class="badge badge--dot rec__badge" :class="getAttendanceStatusClass(att.attendance_status)">
                {{ getAttendanceStatusLabel(att.attendance_status) }}
              </span>
            </span>
            <span class="tm tm--col">
              <span v-if="att.check_in">{{ formatTime(att.check_in) }}</span>
              <span v-if="att.check_out" class="tm__out">{{ formatTime(att.check_out) }}</span>
            </span>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
/* Theme variables live on the root element (a scoped :root never matched) */
.checkin-page {
  --color-member: #34c759;
  --color-staff: #5856d6;
  max-width: 1400px;
  margin: 0 auto;
}

.seg-lg button {
  height: 38px;
  padding: 0 22px;
  font-size: 14px;
}

.col {
  display: flex;
  flex-direction: column;
  gap: var(--card-gap);
  min-width: 0;
}

.mono {
  font-variant-numeric: tabular-nums;
}

.stage {
  padding: 24px;
}

/* Large search */
.bigsearch {
  position: relative;
}

.bigsearch svg {
  position: absolute;
  left: 22px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--color-accent);
  pointer-events: none;
}

.bigsearch--staff svg {
  color: var(--color-staff);
}

.bigsearch input {
  width: 100%;
  height: 68px;
  padding: 0 24px 0 62px;
  border: 0;
  border-radius: var(--radius-xl);
  background: var(--color-bg-primary);
  box-shadow: inset 0 0 0 2px var(--color-accent), var(--ring-focus);
  font: 500 22px var(--font-body);
  color: var(--color-text-primary);
  outline: none;
}

.bigsearch--staff input {
  box-shadow: inset 0 0 0 2px var(--color-staff);
}

.hint {
  margin: 10px 4px 0;
  font-size: 13px;
  color: var(--color-text-secondary);
}

.rlist {
  margin-top: 14px;
  display: grid;
  gap: 8px;
}

.rr {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  min-height: 64px;
  padding: 12px 16px;
  border: 0;
  border-radius: var(--radius-lg);
  background: var(--color-bg-quaternary);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.rr:first-child {
  box-shadow: inset 0 0 0 1.5px var(--color-accent-light);
  background: var(--color-accent-light);
}

.rr:hover {
  background: var(--color-bg-tertiary);
}

.rr .avatar {
  width: 42px;
  height: 42px;
}

.rr__m {
  flex: 1;
  min-width: 0;
}

.rr__m b {
  display: block;
  font-size: 17px;
  font-weight: 600;
}

.rr__m small {
  font-size: 13px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.err {
  margin-top: 14px;
  align-items: center;
}

/* Today card */
.today {
  display: flex;
  align-items: flex-end;
  line-height: 1;
  justify-content: space-between;
  margin-bottom: 6px;
}

.today .display-number {
  font-size: 64px;
}

.tag-live {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-success-ink);
}

.tag-live i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-success);
  box-shadow: 0 0 0 4px var(--color-success-light);
}

.today-h {
  margin: 14px 0 2px;
}

.muted {
  margin: 12px 0 0;
  color: var(--color-text-secondary);
  font-size: var(--fs-callout);
}

.rec .list-row__title,
.rec .list-row__sub { display: block; }

.rec {
  padding-inline: 0;
  --divider-inset: 52px;
}

.rec__badge {
  height: 22px;
  margin-top: 4px;
}

.tm {
  font-size: 15px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.tm--col {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}

.tm__out {
  font-size: 13px;
  font-weight: 500;
  color: var(--color-text-secondary);
}

/* Result panels */
.res {
  --res-a: #23903f;
  --res-b: #16692c;
  --res-ink: #16692c;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 28px;
  border-radius: var(--radius-2xl);
  color: #fff;
  overflow: hidden;
  box-shadow: var(--shadow-lg);
}

.res--ok {
  background: radial-gradient(80% 90% at 100% 0%, rgba(255, 255, 255, 0.16), transparent 60%), linear-gradient(160deg, var(--res-a), var(--res-b));
}

.res--no {
  --res-a: #d70015;
  --res-b: #98000f;
  --res-ink: #98000f;
  background: radial-gradient(80% 90% at 100% 0%, rgba(255, 255, 255, 0.14), transparent 60%), linear-gradient(160deg, var(--res-a), var(--res-b));
}

.res--wait {
  --res-ink: #3a3a3c;
  background: linear-gradient(160deg, #48484a, #2c2c2e);
}

.res__top {
  display: flex;
  align-items: center;
  gap: 18px;
}

.res__icon {
  width: 76px;
  height: 76px;
  border-radius: 50%;
  background: #fff;
  color: var(--res-a);
  display: grid;
  place-items: center;
  flex-shrink: 0;
  animation: pop 350ms var(--ease-spring) both;
}

.res--wait .res__icon {
  color: #48484a;
}

.res__title {
  font-size: 44px;
  line-height: 1.05;
  font-weight: 800;
  letter-spacing: -0.02em;
}

.res__sub {
  margin-top: 4px;
  font-size: 16px;
  font-weight: 600;
}

.res__who {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 18px;
  border-radius: var(--radius-lg);
  background: rgba(0, 0, 0, 0.2);
}

.res__who .av {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.22);
  display: grid;
  place-items: center;
  font-size: 22px;
  font-weight: 700;
}

.res__who h3 {
  margin: 0;
  color: inherit;
  font-size: 26px;
  line-height: 1.15;
  font-weight: 700;
}

.res__who small {
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}

.res__who .st {
  margin-left: auto;
  font-size: 13px;
  font-weight: 700;
  padding: 5px 12px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.2);
}

.reason {
  font-size: 30px;
  line-height: 1.15;
  font-weight: 800;
  padding: 14px 18px;
  border-radius: var(--radius-lg);
  background: rgba(0, 0, 0, 0.22);
}

.reason small {
  display: block;
  margin-top: 6px;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.5;
}

.res__warn {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-radius: 14px;
  background: var(--color-bg-primary);
  color: var(--color-warning-ink);
  font-size: 15px;
  font-weight: 600;
}

.res__warn svg {
  flex-shrink: 0;
}

.res__warn small {
  display: block;
  font-size: 13px;
  font-weight: 500;
}

.res__grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.res__grid > div {
  background: rgba(255, 255, 255, 0.12);
  border-radius: 14px;
  padding: 12px 14px;
  min-width: 0;
}

.res__grid span:not(.plan-name) {
  display: block;
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 2px;
}

.res__grid b {
  font-size: 16px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.res__grid .big b {
  font-size: 34px;
  line-height: 1;
  font-weight: 800;
}

.res__grid .low-warning {
  display: block;
  margin-top: 4px;
  font-size: 13px;
  font-weight: 600;
}

.res__grid .wide {
  grid-column: 1 / -1;
}

.res__acts {
  display: flex;
  gap: 10px;
  margin-top: auto;
}

.res__acts button {
  height: 60px;
  border: 0;
  border-radius: 99px;
  font: 700 18px var(--font-body);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  transition: transform var(--duration-fast) var(--ease-out);
}

.res__acts button:active:not(:disabled) {
  transform: scale(0.98);
}

.res__acts .go {
  flex: 2;
  background: #fff;
  color: var(--res-ink);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18);
}

.res__acts .cx {
  flex: 1;
  background: rgba(255, 255, 255, 0.2);
  color: #fff;
}

.res--no .res__acts .go {
  background: rgba(255, 255, 255, 0.18);
  color: rgba(255, 255, 255, 0.78);
  box-shadow: none;
  cursor: not-allowed;
}

.res--no .res__acts .cx {
  flex: 2;
  order: -1;
  background: #fff;
  color: var(--res-ink);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18);
}

.res--done {
  align-items: center;
  text-align: center;
  justify-content: center;
}

.res--done .res__icon {
  width: 96px;
  height: 96px;
}

.res--done .res__title {
  font-size: 40px;
}

.res--done .nm {
  font-size: 22px;
  font-weight: 600;
}

.chips-w {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
}

.chipw {
  display: inline-flex;
  align-items: center;
  height: 34px;
  padding: 0 16px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.2);
  font-size: 15px;
  font-weight: 700;
}

/* Scanning card (the page's single ink surface) */
.scan {
  padding: 24px;
}

.scan-h {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

.scan-h h3 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: #fff;
}

.scanner-close {
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
}

.cam {
  position: relative;
  aspect-ratio: 4 / 3;
  max-height: 420px;
  margin: 0 auto;
  border-radius: var(--radius-xl);
  overflow: hidden;
  background: radial-gradient(70% 70% at 50% 40%, #2c2c2e, #0d0d0f);
}

.cam__video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.shade {
  position: absolute;
  inset: 18% 20%;
  box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.42);
  pointer-events: none;
}

.corners {
  position: absolute;
  inset: 18% 20%;
}

.corners i {
  position: absolute;
  width: 34px;
  height: 34px;
  border: 4px solid #30d158;
  border-radius: 6px;
}

.corners i:nth-child(1) { left: 0; top: 0; border-right: 0; border-bottom: 0; }
.corners i:nth-child(2) { right: 0; top: 0; border-left: 0; border-bottom: 0; }
.corners i:nth-child(3) { left: 0; bottom: 0; border-right: 0; border-top: 0; }
.corners i:nth-child(4) { right: 0; bottom: 0; border-left: 0; border-top: 0; }

.beam {
  position: absolute;
  left: 6%;
  right: 6%;
  height: 3px;
  border-radius: 3px;
  background: linear-gradient(90deg, transparent, #30d158, transparent);
  box-shadow: 0 0 18px #30d158;
  animation: sweep 2.2s ease-in-out infinite;
}

@keyframes sweep {
  0%, 100% { top: 8%; }
  50% { top: 90%; }
}

.scan-hint {
  margin: 14px 0 0;
  text-align: center;
  font-size: 16px;
  font-weight: 600;
  color: #fff;
}

.scan-sub {
  margin: 4px 0 0;
  text-align: center;
  font-size: 13px;
  color: rgba(245, 245, 247, 0.66);
}

/* Staff punch panel */
.staff {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px;
  border-radius: var(--radius-2xl);
  background: var(--pastel-lavender);
  color: var(--pastel-lavender-ink);
}

.staff__h {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.staff__who {
  display: flex;
  align-items: center;
  gap: 14px;
}

.staff__who .av {
  width: 54px;
  height: 54px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--color-bg-primary);
  color: var(--color-staff);
  font-size: 22px;
  font-weight: 700;
}

.staff__who b {
  display: block;
  font-size: 24px;
  line-height: 1.15;
  color: var(--color-text-primary);
}

.staff__who small {
  font-size: 13px;
}

.staff__grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.staff__grid > div {
  background: rgba(255, 255, 255, 0.62);
  border-radius: 14px;
  padding: 10px 14px;
}

.staff__grid .wide {
  grid-column: 1 / -1;
}

.staff__grid span:first-child {
  display: block;
  font-size: 12px;
  font-weight: 600;
}

.staff__grid b {
  font-size: 16px;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}

.row2 {
  display: flex;
  gap: 8px;
  margin-top: auto;
}

.row2 .btn-tinted-gray {
  flex: 1;
  height: 56px;
  font-size: 15px;
}

.row2 .punch {
  flex: 2;
  height: 56px;
  font-size: 17px;
  background: linear-gradient(180deg, #6967e0, var(--color-staff));
  color: #fff;
  box-shadow: 0 6px 16px rgba(88, 86, 214, 0.35);
}

/* QR modal */
.qr-scanner-overlay {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-lg);
  background: rgba(0, 0, 0, 0.72);
  backdrop-filter: blur(12px);
}

.qr-scanner-modal {
  width: 100%;
  max-width: 500px;
}

.spinner {
  display: inline-block;
  width: 18px;
  height: 18px;
  border: 2.5px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
  vertical-align: -3px;
}

@media (max-width: 900px) {
  .res__title {
    font-size: 34px;
  }

  .reason {
    font-size: 24px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .beam {
    animation: none;
    top: 50%;
  }

  .res__icon,
  .spinner {
    animation: none;
  }
}
</style>
