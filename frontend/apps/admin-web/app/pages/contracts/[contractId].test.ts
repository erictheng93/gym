import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { computed, onMounted, watch, reactive } from 'vue'
import { toLocalDateString } from '@gym-nexus/shared/utils'
import ContractDetailPage from './[contractId].vue'
import { normalizeContractDetail, type ApiContractDetail } from '~/composables/useContracts'
import { MESSAGES, PAGES } from '~/constants'

// vitest.setup.ts replaces computed/watch/onMounted with inert fakes for composable tests;
// a page test needs Vue's real reactivity.
vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onMounted', onMounted)
vi.stubGlobal('reactive', reactive)

const CONTRACT_ID = 'c0a8012e-0000-4000-8000-000000000001'
const today = new Date()
const dateFromToday = (days: number) => toLocalDateString(
  new Date(today.getFullYear(), today.getMonth(), today.getDate() + days)
)
const endDate = dateFromToday(30)
const displayDate = (date: string) => new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'long' }).format(new Date(date))

vi.stubGlobal('useRoute', () => ({ params: { contractId: CONTRACT_ID } }))
const mockPush = vi.fn()
vi.stubGlobal('useRouter', () => ({ push: mockPush, back: vi.fn() }))
vi.stubGlobal('definePageMeta', vi.fn())

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.stubGlobal('useToast', () => toast)
const mockConfirm = vi.fn()
vi.stubGlobal('useConfirm', () => ({ confirm: mockConfirm }))

const contractsApi = {
  getContract: vi.fn(),
  activateContract: vi.fn(),
  pauseContract: vi.fn(),
  resumeContract: vi.fn(),
  extendContract: vi.fn(),
  cancelContract: vi.fn(),
  transferContract: vi.fn(),
  renewContract: vi.fn(),
  deliverContractForReview: vi.fn()
}
vi.stubGlobal('useContracts', () => contractsApi)
const couponsApi = { validateCoupon: vi.fn(), redeemCoupon: vi.fn() }
vi.stubGlobal('useCoupons', () => couponsApi)

const authUser = ref<{ role: string }>({ role: 'manager' })
vi.stubGlobal('useAuth', () => ({ user: authUser }))
const mockSearchMembers = vi.fn()
vi.stubGlobal('useMembers', () => ({ searchMembers: mockSearchMembers }))

const paymentsState = ref<unknown[]>([])
const mockFetchPayments = vi.fn()
const mockCreatePayment = vi.fn()
const mockGetPaymentStats = vi.fn()
const EMPTY_STATS = { totalIncome: 0, totalRefund: 0, netIncome: 0, paymentCount: 0 }
vi.stubGlobal('usePayments', () => ({ fetchPayments: mockFetchPayments, payments: paymentsState, createPayment: mockCreatePayment, getPaymentStats: mockGetPaymentStats }))

const mockOfContract = vi.fn()
vi.mock('~/composables/useReceivables', async importOriginal => ({
  ...await importOriginal<typeof import('~/composables/useReceivables')>(),
  useReceivables: () => ({ ofContract: mockOfContract })
}))

/** GET /api/contracts/:id exactly as the backend sends it */
const wire = (overrides: {
  paymentStatus?: ApiContractDetail['contract']['paymentStatus']
  displayPaymentStatus?: ApiContractDetail['contract']['displayPaymentStatus']
  status?: string; allowPause?: boolean; allowTransfer?: boolean; paidAmount?: string
  digitalSignature?: string | null; signatureUrl?: string | null; requireContractSignature?: boolean
  renewalStartDate?: string | null
  startDate?: string
  endDate?: string
  planType?: 'TIME_BASED' | 'COUNT_BASED'
  review?: ApiContractDetail['review']
  coupon?: ApiContractDetail['coupon']
} = {}): ApiContractDetail => ({
  requireContractSignature: overrides.requireContractSignature,
  renewalStartDate: overrides.renewalStartDate !== undefined ? overrides.renewalStartDate : dateFromToday(31),
  coupon: overrides.coupon,
  review: overrides.review,
  contract: {
    id: CONTRACT_ID,
    contractNo: 'C2026000001',
    memberId: 'a1b2c3d4-0000-4000-8000-000000000001',
    planId: 'p0000000-0000-4000-8000-000000000001',
    branchId: 'b0000000-0000-4000-8000-000000000001',
    salesPersonId: null,
    status: (overrides.status ?? 'ACTIVE') as ApiContractDetail['contract']['status'],
    signDate: dateFromToday(-335),
    startDate: overrides.startDate ?? dateFromToday(-335),
    originalEndDate: endDate,
    endDate: overrides.endDate ?? endDate,
    remainingCounts: null,
    soldCounts: null,
    totalAmount: '30000.00',
    paidAmount: overrides.paidAmount ?? '12000.00',
    paymentStatus: overrides.paymentStatus ?? 'PARTIAL',
    displayPaymentStatus: overrides.displayPaymentStatus ?? overrides.paymentStatus ?? 'PARTIAL',
    digitalSignature: overrides.digitalSignature ?? null,
    contractPdf: overrides.digitalSignature ? 'signed-pdf' : null,
    notes: null
  },
  member: { id: 'a1b2c3d4-0000-4000-8000-000000000001', fullName: '王小明', memberCode: 'M0001', phone: '0912345678', email: null },
  plan: {
    id: 'p0000000-0000-4000-8000-000000000001',
    name: '年卡',
    planType: overrides.planType ?? 'TIME_BASED',
    price: '30000.00',
    durationMonths: 12,
    classCounts: null,
    allowPause: overrides.allowPause ?? true,
    allowTransfer: overrides.allowTransfer ?? true
  },
  branch: { id: 'b0000000-0000-4000-8000-000000000001', name: '信義店' },
  salesPerson: { id: 'e-1', fullName: '林業務' },
  signatureUrl: overrides.signatureUrl ?? null,
  logs: [{
    id: 'l-1',
    contractId: CONTRACT_ID,
    logType: 'EXTEND',
    startDate: dateFromToday(23),
    endDate,
    daysAffected: 7,
    reason: '設備維修補償',
    dateCreated: `${dateFromToday(-7)}T03:00:00.000Z`,
    createdByName: '林業務'
  }]
})

const loadAs = (overrides: Parameters<typeof wire>[0] = {}) =>
  contractsApi.getContract.mockResolvedValue(normalizeContractDetail(wire(overrides)))

async function mountPage() {
  const wrapper = mount(ContractDetailPage, {
    global: { stubs: { NuxtLink: { template: '<a><slot /></a>' }, teleport: true, ContractInstalments: { name: 'ContractInstalments', props: ['states', 'status', 'paidAmount', 'canManage'], emits: ['changed'], template: '<div data-testid="instalments" />' }, ContractSignDialog: { props: ['memberId', 'contractId'], emits: ['signed'], template: '<button class="sign-stub" @click="$emit(\'signed\')">簽署</button>' } } }
  })
  await flushPromises()
  return wrapper
}

const modalWith = (w: VueWrapper, hint: string) =>
  w.findAll('.modal-content').find(m => m.text().includes(hint))!

const headerButton = (w: VueWrapper, label: string) =>
  w.findAll('.header-actions button').find(b => b.text().includes(label))

describe('contracts/[contractId].vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    paymentsState.value = []
    authUser.value = { role: 'manager' }
    mockFetchPayments.mockResolvedValue(undefined)
    mockGetPaymentStats.mockResolvedValue(EMPTY_STATS)
    mockOfContract.mockResolvedValue([])
    loadAs()
  })

  describe('已收 / 尚欠', () => {
    const payText = async () => (await mountPage()).find('.hero-c__pay').text().replace(/\s+/g, '')

    it('totals the whole payment history from the contract-scoped summary, net of refunds', async () => {
      // the payment list holds only its first page; the totals must not come from it
      paymentsState.value = [{ id: 'p1', type: 'INCOME', status: 'COMPLETED', amount: '1000.00' }]
      mockGetPaymentStats.mockResolvedValue({ totalIncome: 21000, totalRefund: 1000, netIncome: 20000, paymentCount: 22 })
      const text = await payText()
      expect(mockGetPaymentStats).toHaveBeenCalledWith(undefined, undefined, undefined, CONTRACT_ID)
      expect(text).toContain('已收NT$20,000')
    })

    it("falls back to the contract's paidAmount when the summary comes back empty (request failed)", async () => {
      const text = await payText() // summary all zeros, paidAmount 12000
      expect(text).toContain('已收NT$12,000')
    })
  })

  describe('分期', () => {
    const state = (id: string | null, outstanding: string) =>
      ({ id, dueDate: id && '2027-01-01', amount: '9000.00', paid: '0.00', writtenOff: '0.00', outstanding, overdue: false })

    it('owes what the instalments still owe, so a write-off is not shown as debt', async () => {
      mockOfContract.mockResolvedValue([state('r1', '0.00'), state('r2', '5000.00')])
      const wrapper = await mountPage()
      expect(wrapper.find('.hero-c__pay').text().replace(/\s+/g, '')).toContain('尚欠NT$5,000')
      const block = wrapper.getComponent({ name: 'ContractInstalments' })
      expect(block.props()).toMatchObject({ status: 'ACTIVE', paidAmount: 12000, canManage: true })
      block.vm.$emit('changed')
      await flushPromises()
      expect(contractsApi.getContract).toHaveBeenCalledTimes(2)
      expect(mockOfContract).toHaveBeenCalledTimes(2)
    })

    it('does not add a refund back to the balance of a contract without a schedule', async () => {
      mockGetPaymentStats.mockResolvedValue({ totalIncome: 12000, totalRefund: 1000, netIncome: 11000, paymentCount: 2 })
      mockOfContract.mockResolvedValue([state(null, '18000.00')])
      expect((await mountPage()).find('.hero-c__pay').text().replace(/\s+/g, '')).toBe('已收NT$11,000尚欠NT$18,000')
    })

    it('labels a contract closed by a write-off as settled', async () => {
      loadAs({ displayPaymentStatus: 'SETTLED' })
      const hero = (await mountPage()).find('.hero-c__r').text()
      expect(hero).toContain('已結清')
      expect(hero).not.toContain('部分付款')
    })

    it('is left out when nothing is owed, and is read-only for the front desk', async () => {
      expect((await mountPage()).find('[data-testid="instalments"]').exists()).toBe(false)
      authUser.value = { role: 'staff' }
      mockOfContract.mockResolvedValue([state(null, '18000.00')])
      expect((await mountPage()).getComponent({ name: 'ContractInstalments' }).props('canManage')).toBe(false)
    })
  })

  it('labels a voided payment in the contract detail', async () => {
    paymentsState.value = [{ id: 'p1', type: 'INCOME', status: 'VOIDED', amount: '1000.00' }]
    expect((await mountPage()).get('[data-testid="payment-record-status"]').text()).toBe('已作廢')
  })

  it('renders the nested camelCase detail the backend returns', async () => {
    const wrapper = await mountPage()
    const text = wrapper.text()

    expect(contractsApi.getContract).toHaveBeenCalledWith(CONTRACT_ID, true)
    expect(text).toContain('C2026000001')
    expect(text).toContain('王小明')
    expect(text).toContain('M0001')
    expect(text).toContain('年卡')
    expect(text).toContain('NT$30,000')
    expect(text).toContain('信義店')
    expect(text).toContain('林業務')
    expect(text).toContain('12 ' + PAGES.CONTRACTS.MONTHS)
    expect(text).toContain('設備維修補償')
    expect(wrapper.find('.count-remaining').exists()).toBe(false)
  })

  it.each([
    { remainingCounts: 4, soldCounts: 10, expected: '4 / 10' },
    { remainingCounts: 4, soldCounts: null, expected: '4' },
    { remainingCounts: 0, soldCounts: 0, expected: '0 / 0' }
  ])('shows $expected from the contract after the plan changes to 20 lessons', async ({ remainingCounts, soldCounts, expected }) => {
    const detail = wire()
    detail.contract.remainingCounts = remainingCounts
    detail.contract.soldCounts = soldCounts
    detail.plan = { id: detail.contract.planId, name: '教練課', planType: 'COUNT_BASED', classCounts: 20, durationMonths: 6 }
    contractsApi.getContract.mockResolvedValueOnce(normalizeContractDetail(detail))
    const page = await mountPage()
    expect(page.get('.count-remaining').text()).toBe(expected)
    expect(page.text()).not.toContain('6 個月')
  })

  it('shows pause / extend / terminate / transfer / renew for a paid ACTIVE contract (manager)', async () => {
    loadAs({ paidAmount: '30000.00', paymentStatus: 'PAID' })
    const wrapper = await mountPage()

    for (const label of [
      PAGES.CONTRACTS.PAUSE_CONTRACT, PAGES.CONTRACTS.EXTEND_CONTRACT, PAGES.CONTRACTS.TERMINATE_CONTRACT,
      PAGES.CONTRACTS.TRANSFER_CONTRACT, PAGES.CONTRACTS.RENEW_CONTRACT
    ]) {
      const button = headerButton(wrapper, label)
      expect(button, label).toBeDefined()
      expect(button!.attributes('disabled'), label).toBeUndefined()
    }
    expect(headerButton(wrapper, PAGES.CONTRACTS.ACTIVATE_CONTRACT)).toBeUndefined()
    expect(wrapper.text()).not.toContain('尚未開放')
  })

  it('hides transfer for staff, for a plan that does not allow it, and for a PAUSED contract', async () => {
    authUser.value = { role: 'staff' }
    let wrapper = await mountPage()
    expect(headerButton(wrapper, PAGES.CONTRACTS.TRANSFER_CONTRACT)).toBeUndefined()
    expect(headerButton(wrapper, PAGES.CONTRACTS.RENEW_CONTRACT)).toBeDefined() // renew is open to staff

    authUser.value = { role: 'manager' }
    loadAs({ allowTransfer: false })
    wrapper = await mountPage()
    expect(headerButton(wrapper, PAGES.CONTRACTS.TRANSFER_CONTRACT)).toBeUndefined()

    loadAs({ status: 'PAUSED' })
    wrapper = await mountPage()
    expect(headerButton(wrapper, PAGES.CONTRACTS.TRANSFER_CONTRACT)).toBeUndefined()
    expect(headerButton(wrapper, PAGES.CONTRACTS.RENEW_CONTRACT)).toBeUndefined()
  })

  it('transfers to the searched member with an optional fee and opens the new contract', async () => {
    mockSearchMembers.mockResolvedValue([
      // the current holder is filtered out of the results
      { id: 'a1b2c3d4-0000-4000-8000-000000000001', fullName: '王小明', memberCode: 'M0001', phone: '0912345678' },
      { id: 'm-2', fullName: '陳小華', memberCode: 'M0002', phone: '0922000000' }
    ])
    contractsApi.transferContract.mockResolvedValue({ original: { id: CONTRACT_ID }, contract: { id: 'new-contract' } })
    loadAs({ paidAmount: '30000.00', paymentStatus: 'PAID' })
    const wrapper = await mountPage()

    await headerButton(wrapper, PAGES.CONTRACTS.TRANSFER_CONTRACT)!.trigger('click')
    const modal = () => modalWith(wrapper, PAGES.CONTRACTS.TRANSFER_HINT)
    expect(modal().find('[data-testid="confirm-transfer"]').attributes('disabled')).toBeDefined()

    await modal().find('[data-testid="transfer-search"]').setValue('陳')
    await modal().find('[data-testid="transfer-search"]').trigger('keydown.enter')
    await flushPromises()
    expect(mockSearchMembers).toHaveBeenCalledWith('陳', 8)
    const results = modal().findAll('[data-testid="transfer-result"]')
    expect(results).toHaveLength(1)
    await results[0]!.trigger('click')
    expect(modal().find('[data-testid="transfer-selected"]').text()).toContain('陳小華')

    await modal().find('[data-testid="transfer-fee"]').setValue(300)
    await modal().find('[data-testid="transfer-fee-method"]').setValue('LINE_PAY')
    await modal().find('[data-testid="confirm-transfer"]').trigger('click')
    await flushPromises()

    expect(contractsApi.transferContract).toHaveBeenCalledWith(CONTRACT_ID, {
      toMemberId: 'm-2', fee: 300, paymentMethod: 'LINE_PAY', reason: undefined
    })
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.CONTRACT_TRANSFERRED)
    expect(mockPush).toHaveBeenCalledWith('/contracts/new-contract')
  })

  it('renews after confirmation and redirects to the new draft', async () => {
    mockConfirm.mockResolvedValue(true)
    contractsApi.renewContract.mockResolvedValue({ id: 'renewal-draft', status: 'DRAFT' })
    const wrapper = await mountPage()

    await headerButton(wrapper, PAGES.CONTRACTS.RENEW_CONTRACT)!.trigger('click')
    await flushPromises()

    // The renewal starts the day after the current contract ends.
    const { message } = mockConfirm.mock.calls[0]![0]
    expect(message).toContain(displayDate(dateFromToday(31)))
    expect(message).toContain('NT$30,000')
    expect(contractsApi.renewContract).toHaveBeenCalledWith(CONTRACT_ID)
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.CONTRACT_RENEWED)
    expect(mockPush).toHaveBeenCalledWith('/contracts/renewal-draft')
  })

  it('displays the backend-provided renewalStartDate even when earlier than endDate + 1', async () => {
    const earlyDate = dateFromToday(5)
    loadAs({ renewalStartDate: earlyDate })
    mockConfirm.mockResolvedValue(false)
    const wrapper = await mountPage()

    await headerButton(wrapper, PAGES.CONTRACTS.RENEW_CONTRACT)!.trigger('click')
    await flushPromises()

    const { message } = mockConfirm.mock.calls[0]![0]
    expect(message).toContain(displayDate(earlyDate))
    expect(message).not.toContain(displayDate(dateFromToday(31)))
  })

  it('does not renew when the confirmation is dismissed', async () => {
    mockConfirm.mockResolvedValue(false)
    const wrapper = await mountPage()
    await headerButton(wrapper, PAGES.CONTRACTS.RENEW_CONTRACT)!.trigger('click')
    await flushPromises()
    expect(contractsApi.renewContract).not.toHaveBeenCalled()
  })

  const pending = { deliveredOn: null, signableOn: dateFromToday(4) }
  const ready = { deliveredOn: dateFromToday(-4), signableOn: dateFromToday(0) }

  it('offers delivery before signing, confirms the shifted start date and reloads after success only', async () => {
    loadAs({ status: 'DRAFT', review: pending })
    const w = await mountPage()
    const deliver = () => w.get('[data-testid=deliver]')
    expect(deliver().text()).toBe('交付合約供審閱')
    expect(w.find('.signature-action').exists()).toBe(false)
    expect(headerButton(w, PAGES.CONTRACTS.ACTIVATE_CONTRACT)!.attributes('disabled')).toBeDefined()
    expect(w.get('[data-testid=signature-card]').text()).toContain(PAGES.CONTRACTS.SIGN_REQUIRED_TO_ACTIVATE)
    mockConfirm.mockResolvedValueOnce(false).mockResolvedValue(true)
    await deliver().trigger('click')
    expect(mockConfirm.mock.calls[0]![0].message).toContain('起始日會改為 ' + pending.signableOn)
    expect(contractsApi.deliverContractForReview).not.toHaveBeenCalled()
    contractsApi.deliverContractForReview.mockResolvedValueOnce(null).mockResolvedValueOnce({})
    await deliver().trigger('click')
    await flushPromises()
    expect(contractsApi.getContract).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
    await deliver().trigger('click')
    await flushPromises()
    expect(contractsApi.deliverContractForReview).toHaveBeenCalledWith(CONTRACT_ID)
    expect(contractsApi.getContract).toHaveBeenCalledTimes(2)
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('下載'))
  })

  it('does not promise a shift for a later draft', async () => {
    loadAs({ status: 'DRAFT', review: pending, startDate: dateFromToday(10) })
    mockConfirm.mockResolvedValueOnce(false)
    await (await mountPage()).get('[data-testid=deliver]').trigger('click')
    expect(mockConfirm.mock.calls[0]![0].message).not.toContain('順延')
  })

  it('shows the supplied review dates and disables early signing', async () => {
    const review = { deliveredOn: dateFromToday(-1), signableOn: dateFromToday(3) }
    loadAs({ status: 'ACTIVE', review })
    const w = await mountPage()
    expect(w.text()).toContain('已於 ' + review.deliveredOn + ' 交付，最早 ' + review.signableOn + ' 可簽名')
    expect(w.get('.signature-action').attributes('disabled')).toBeDefined()
    expect(w.text()).toContain('下載審閱用合約')
    mockConfirm.mockResolvedValueOnce(false)
    await w.get('[data-testid=deliver]').trigger('click')
    expect(mockConfirm.mock.calls[0]![0].message).toContain('審閱期會重新計算')
  })

  it('warns when delivering again would shift the dates of a draft', async () => {
    const review = { ...ready, signableIfDeliveredToday: dateFromToday(4) }
    loadAs({ status: 'DRAFT', review, startDate: ready.signableOn })
    mockConfirm.mockResolvedValueOnce(false)
    await (await mountPage()).get('[data-testid=deliver]').trigger('click')
    const message = mockConfirm.mock.calls[0]![0].message
    expect(message).toContain('審閱期會重新計算')
    expect(message).toContain('起始日會改為 ' + review.signableIfDeliveredToday)
    expect(message).toContain('到期日順延相同天數')
  })

  it('opens the signing dialog when eligible and reloads after signing', async () => {
    loadAs({ status: 'DRAFT', review: ready })
    const w = await mountPage()
    expect(w.get('[data-testid=deliver]').text()).toBe('重新交付')
    await w.get('.signature-action').trigger('click')
    await w.get('.sign-stub').trigger('click')
    await flushPromises()
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.CONTRACT_SIGNED)
    expect(contractsApi.getContract).toHaveBeenCalledTimes(2)
  })

  it('shows guardian details and no delivery controls on a signed draft', async () => {
    const row = wire({ status: 'DRAFT', digitalSignature: 'file-1', review: ready })
    Object.assign(row.contract, { guardianName: '林小姐', guardianPhone: '0911111111' })
    contractsApi.getContract.mockResolvedValue(normalizeContractDetail(row))
    const w = await mountPage()
    expect(w.text()).toContain('林小姐')
    expect(w.text()).toContain('0911111111')
    expect(w.text()).not.toMatch(/交付|下載審閱用合約/)
  })

  it('shows the stored signature image and offers no re-sign on a signed ACTIVE contract', async () => {
    loadAs({ digitalSignature: 'file-1', signatureUrl: 'https://r2.test/sig.png' })
    const wrapper = await mountPage()
    expect(wrapper.find('.signature-preview img').attributes('src')).toBe('https://r2.test/sig.png')
    expect(wrapper.find('.signature-action').exists()).toBe(false)
  })

  it('does not open transfer while money is owing', async () => {
    const button = headerButton(await mountPage(), PAGES.CONTRACTS.TRANSFER_CONTRACT)!
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.attributes('title')).toBe(PAGES.CONTRACTS.PAY_BEFORE_TRANSFER)
  })

  it('refuses to pause from a future date, and pauses with the chosen range otherwise', async () => {
    const wrapper = await mountPage()
    await headerButton(wrapper, PAGES.CONTRACTS.PAUSE_CONTRACT)!.trigger('click')
    const [start, end] = wrapper.findAll('.modal-content input[type="date"]')
    const confirm = () => wrapper.findAll('.modal-actions button').find(b => b.text() === PAGES.CONTRACTS.CONFIRM_PAUSE)!
    await end!.setValue(dateFromToday(10))
    expect(confirm().attributes('disabled')).toBeUndefined()
    await start!.setValue(dateFromToday(1))
    expect(confirm().attributes('disabled')).toBeDefined()

    await start!.setValue(dateFromToday(0))
    await confirm().trigger('click')
    await flushPromises()
    expect(contractsApi.pauseContract).toHaveBeenCalledWith(CONTRACT_ID, { startDate: dateFromToday(0), endDate: dateFromToday(10), reason: undefined })
  })

  it('previews affected PT sessions on pause: lists 4 dates, hides when 0, and shows error on failure', async () => {
    const dates = [dateFromToday(1), dateFromToday(3), dateFromToday(5), dateFromToday(7)]
    contractsApi.pauseContract
      .mockResolvedValueOnce({ cancelledPtDates: dates })
      .mockResolvedValueOnce({ cancelledPtDates: [] })
      .mockRejectedValueOnce(new Error('暫停起始日不可早於上次恢復日'))

    const wrapper = await mountPage()
    await headerButton(wrapper, PAGES.CONTRACTS.PAUSE_CONTRACT)!.trigger('click')
    const [, end] = wrapper.findAll('.modal-content input[type="date"]')
    const confirm = () => wrapper.findAll('.modal-actions button').find(b => b.text() === PAGES.CONTRACTS.CONFIRM_PAUSE)!

    await end!.setValue(dateFromToday(10))
    await flushPromises()
    expect(contractsApi.pauseContract).toHaveBeenCalledWith(CONTRACT_ID, {
      startDate: dateFromToday(0), endDate: dateFromToday(10), preview: true
    })
    const previewList = wrapper.get('[data-testid="pause-preview-list"]')
    expect(previewList.text()).toContain('暫停期間的 4 堂教練課會取消')
    for (const d of dates) expect(previewList.text()).toContain(d)

    await end!.setValue(dateFromToday(12))
    await flushPromises()
    expect(wrapper.find('[data-testid="pause-preview-list"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="pause-preview-error"]').exists()).toBe(false)

    await end!.setValue(dateFromToday(14))
    await flushPromises()
    expect(wrapper.get('[data-testid="pause-preview-error"]').text()).toContain('暫停起始日不可早於上次恢復日')
    expect(confirm().attributes('disabled')).toBeDefined()
  })

  it('disables confirm pause while the PT cancellation preview is still loading', async () => {
    let resolvePreview!: (value: { cancelledPtDates: string[] }) => void
    contractsApi.pauseContract.mockImplementationOnce(() => new Promise(resolve => { resolvePreview = resolve }))

    const wrapper = await mountPage()
    await headerButton(wrapper, PAGES.CONTRACTS.PAUSE_CONTRACT)!.trigger('click')
    const [, end] = wrapper.findAll('.modal-content input[type="date"]')
    const confirm = () => wrapper.findAll('.modal-actions button').find(b => b.text() === PAGES.CONTRACTS.CONFIRM_PAUSE)!

    await end!.setValue(dateFromToday(10))
    expect(confirm().attributes('disabled')).toBeDefined()

    resolvePreview({ cancelledPtDates: [dateFromToday(2)] })
    await flushPromises()
    expect(confirm().attributes('disabled')).toBeUndefined()
  })

  describe('coupon', () => {
    const draft = { status: 'DRAFT', paidAmount: '0.00', paymentStatus: 'UNPAID' as const }

    it('previews the discount, then redeems it on the draft', async () => {
      loadAs({ ...draft, review: ready })
      couponsApi.validateCoupon.mockResolvedValueOnce({ valid: false, reason: '無效的優惠碼或已過期' })
        .mockResolvedValueOnce({ valid: true, coupon: { id: 'cp-1' }, discountAmount: 3000, finalAmount: 27000 })
      couponsApi.redeemCoupon.mockResolvedValue({ id: 'u-1' })
      const wrapper = await mountPage()
      await headerButton(wrapper, PAGES.CONTRACTS.APPLY_COUPON)!.trigger('click')
      expect(wrapper.text()).toContain('金額改變後須重新交付')
      const redeem = () => wrapper.get('[data-testid="redeem-coupon"]')

      await wrapper.get('#coupon-code').setValue('BAD')
      await wrapper.get('[data-testid="check-coupon"]').trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('無效的優惠碼或已過期')
      expect(redeem().attributes('disabled')).toBeDefined()

      await wrapper.get('#coupon-code').setValue('SAVE')
      await wrapper.get('[data-testid="check-coupon"]').trigger('click')
      await flushPromises()
      expect(couponsApi.validateCoupon).toHaveBeenLastCalledWith('SAVE', 30000, 'a1b2c3d4-0000-4000-8000-000000000001')
      expect(wrapper.get('[data-testid="coupon-preview"]').text()).toContain('27,000')
      await redeem().trigger('click')
      await flushPromises()
      expect(couponsApi.redeemCoupon).toHaveBeenCalledWith('cp-1', { memberId: 'a1b2c3d4-0000-4000-8000-000000000001', contractId: CONTRACT_ID })
      expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.COUPON_APPLIED)
    })

    it('shows the coupon used, and offers none on a used, signed or active contract', async () => {
      loadAs({ ...draft, coupon: { code: 'SAVE', name: '開幕優惠', discountAmount: '3000.00' } })
      const wrapper = await mountPage()
      expect(wrapper.get('[data-testid="contract-coupon"]').text()).toContain('開幕優惠（SAVE）')
      expect(headerButton(wrapper, PAGES.CONTRACTS.APPLY_COUPON)).toBeUndefined()
      loadAs({ ...draft, digitalSignature: 'file-1' })
      expect(headerButton(await mountPage(), PAGES.CONTRACTS.APPLY_COUPON)).toBeUndefined()
      loadAs()
      expect(headerButton(await mountPage(), PAGES.CONTRACTS.APPLY_COUPON)).toBeUndefined()
    })
  })

  it('hides pause when the plan does not allow it', async () => {
    loadAs({ allowPause: false })
    const wrapper = await mountPage()
    expect(headerButton(wrapper, PAGES.CONTRACTS.PAUSE_CONTRACT)).toBeUndefined()
  })

  it('keeps 啟用合約 for a signed DRAFT contract and calls activateContract', async () => {
    loadAs({ status: 'DRAFT', digitalSignature: 'file-1' })
    mockConfirm.mockResolvedValue(true)
    contractsApi.activateContract.mockResolvedValue({ id: CONTRACT_ID, status: 'ACTIVE' })
    const wrapper = await mountPage()

    await headerButton(wrapper, PAGES.CONTRACTS.ACTIVATE_CONTRACT)!.trigger('click')
    await flushPromises()

    expect(contractsApi.activateContract).toHaveBeenCalledWith(CONTRACT_ID)
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.CONTRACT_ACTIVATED)
    expect(contractsApi.getContract).toHaveBeenCalledTimes(2) // reloaded
  })

  it('allows unsigned activation when the tenant disables the signature requirement', async () => {
    loadAs({ status: 'DRAFT', requireContractSignature: false })
    mockConfirm.mockResolvedValue(true)
    const wrapper = await mountPage()
    await headerButton(wrapper, PAGES.CONTRACTS.ACTIVATE_CONTRACT)!.trigger('click')
    await flushPromises()
    expect(contractsApi.activateContract).toHaveBeenCalledWith(CONTRACT_ID)
  })

  it('resumes a PAUSED contract through resumeContract', async () => {
    loadAs({ status: 'PAUSED' })
    contractsApi.resumeContract.mockResolvedValue({ id: CONTRACT_ID, status: 'ACTIVE' })
    const wrapper = await mountPage()

    await headerButton(wrapper, PAGES.CONTRACTS.RESUME_CONTRACT)!.trigger('click')
    const confirmResume = wrapper.findAll('.modal-actions button').find(b => b.text() === PAGES.CONTRACTS.CONFIRM_RESUME)!
    await confirmResume.trigger('click')
    await flushPromises()

    expect(contractsApi.resumeContract).toHaveBeenCalledWith(CONTRACT_ID)
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.CONTRACT_RESUMED)
  })

  it('offers no extension of a class pack past its refund deadline, and says a pause leaves the deadline', async () => {
    loadAs({ planType: 'COUNT_BASED', endDate: dateFromToday(-1) })
    const wrapper = await mountPage()
    expect(headerButton(wrapper, PAGES.CONTRACTS.EXTEND_CONTRACT)).toBeUndefined()
    await headerButton(wrapper, PAGES.CONTRACTS.PAUSE_CONTRACT)!.trigger('click')
    expect(wrapper.text()).toContain('暫停不會順延')
    await wrapper.find('[data-testid="pause-start"]').setValue(dateFromToday(-1))
    expect(wrapper.text()).toContain(PAGES.CONTRACTS.PAUSE_HINT)
  })

  it.each([['COUNT_BASED', '可退費至'], ['TIME_BASED', PAGES.CONTRACTS.END_DATE]] as const)('labels the end date of a %s contract', async (planType, label) => {
    loadAs({ planType })
    expect((await mountPage()).find('.period .caption').text()).toMatch(new RegExp(`^${label}`))
  })

  it('still extends a membership past its end date', async () => {
    loadAs({ endDate: dateFromToday(-1) })
    expect(headerButton(await mountPage(), PAGES.CONTRACTS.EXTEND_CONTRACT)).toBeDefined()
  })

  describe('terminate', () => {
    async function openTerminate(wrapper: VueWrapper) {
      await headerButton(wrapper, PAGES.CONTRACTS.TERMINATE_CONTRACT)!.trigger('click')
      // re-query on every access: the teleport stub re-renders the modal's elements
      return { find: (selector: string) => modalWith(wrapper, PAGES.CONTRACTS.TERMINATE_HINT).find(selector) }
    }

    it('sends reason + refund to the single cancel endpoint and never records a payment itself', async () => {
      contractsApi.cancelContract.mockResolvedValue({ contract: { status: 'CANCELLED' }, refund: { id: 'p-1' } })
      const wrapper = await mountPage()
      const modal = await openTerminate(wrapper)

      await modal.find('textarea').setValue('會員搬家')
      await modal.find('input[type="number"]').setValue(1200)
      await modal.find('select').setValue('BANK_TRANSFER')
      await modal.find('button.btn-danger').trigger('click')
      await flushPromises()

      expect(contractsApi.cancelContract).toHaveBeenCalledWith(CONTRACT_ID, {
        reason: '會員搬家',
        refund: { amount: 1200, paymentMethod: 'BANK_TRANSFER' }
      })
      expect(mockCreatePayment).not.toHaveBeenCalled()
      expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.CONTRACT_TERMINATED)
    })

    it('does not toast success when the backend refuses (composable already showed why)', async () => {
      contractsApi.cancelContract.mockResolvedValue(null)
      const wrapper = await mountPage()
      const modal = await openTerminate(wrapper)

      await modal.find('button.btn-danger').trigger('click')
      await flushPromises()

      expect(contractsApi.cancelContract).toHaveBeenCalledWith(CONTRACT_ID, { reason: undefined, refund: null })
      expect(toast.success).not.toHaveBeenCalled()
      expect(contractsApi.getContract).toHaveBeenCalledTimes(1)
    })

    it('lets front-desk staff terminate but not refund', async () => {
      authUser.value = { role: 'staff' }
      contractsApi.cancelContract.mockResolvedValue({ contract: { status: 'CANCELLED' }, refund: null })
      const wrapper = await mountPage()
      const modal = await openTerminate(wrapper)

      expect(modal.find('input[type="number"]').exists()).toBe(false)
      await modal.find('button.btn-danger').trigger('click')
      await flushPromises()
      expect(contractsApi.cancelContract).toHaveBeenCalledWith(CONTRACT_ID, { reason: undefined, refund: null })
    })

    it('asks why a class pack is refunded after its deadline, and only for a refund', async () => {
      contractsApi.cancelContract.mockResolvedValue({ contract: { status: 'CANCELLED' }, refund: { id: 'p-1' } })
      loadAs({ planType: 'COUNT_BASED', endDate: '2020-01-31' })
      const modal = await openTerminate(await mountPage())
      const confirm = () => modal.find('button.btn-danger')
      const reason = () => modal.find('[data-testid="late-reason"]')
      expect(reason().exists()).toBe(false)
      await modal.find('input[type="number"]').setValue(1200)
      expect(modal.find('[data-testid="refund-deadline"]').text()).toContain('2020-01-31')
      expect(confirm().attributes('disabled')).toBeDefined()
      await reason().setValue('  教練離職 ')
      await confirm().trigger('click')
      await flushPromises()
      expect(contractsApi.cancelContract).toHaveBeenCalledWith(CONTRACT_ID, {
        reason: undefined, refund: { amount: 1200, paymentMethod: 'CASH', lateReason: '教練離職' }
      })
    })

    it('blocks a refund above the money received', async () => {
      const wrapper = await mountPage() // paidAmount 12000
      const modal = await openTerminate(wrapper)

      await modal.find('input[type="number"]').setValue(12001)

      expect(modal.find('[data-testid="refund-error"]').exists()).toBe(true)
      expect(modal.find('button.btn-danger').attributes('disabled')).toBeDefined()
    })
  })

  it('extends through extendContract with the entered days', async () => {
    contractsApi.extendContract.mockResolvedValue({ id: CONTRACT_ID })
    const wrapper = await mountPage()

    await headerButton(wrapper, PAGES.CONTRACTS.EXTEND_CONTRACT)!.trigger('click')
    const modal = () => modalWith(wrapper, PAGES.CONTRACTS.EXTEND_HINT)
    await modal().find('input[type="number"]').setValue(10)
    expect(modal().text()).toContain(displayDate(dateFromToday(40)))
    await modal().find('button.btn-primary').trigger('click')
    await flushPromises()

    expect(contractsApi.extendContract).toHaveBeenCalledWith(CONTRACT_ID, { days: 10, reason: undefined })
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.CONTRACT_EXTENDED)
  })

  it('shows no actions for a CANCELLED contract', async () => {
    loadAs({ status: 'CANCELLED', paymentStatus: 'REFUNDED' })
    const wrapper = await mountPage()
    expect(wrapper.findAll('.header-actions button')).toHaveLength(0)
    expect(wrapper.text()).toContain('終止')
    expect(wrapper.text()).toContain('已退款')
    expect(wrapper.get('.hero-c__pay').text().replace(/\s+/g, '')).toBe('已收NT$0尚欠NT$0')
  })
})

describe('contracts/[contractId].vue loading', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    paymentsState.value = []
    authUser.value = { role: 'manager' }
    mockFetchPayments.mockResolvedValue(undefined)
    mockGetPaymentStats.mockResolvedValue(EMPTY_STATS)
    mockOfContract.mockResolvedValue([])
    loadAs()
  })

  it('keeps the contract on screen after an action, even when the refresh fails', async () => {
    const wrapper = await mountPage()
    contractsApi.getContract.mockResolvedValue(null)
    contractsApi.resumeContract.mockResolvedValue({ status: 'ACTIVE' })
    const vm = wrapper.vm as unknown as { handleResume: () => Promise<void> }
    await vm.handleResume()
    await flushPromises()
    expect(wrapper.find('.hero-c').exists()).toBe(true)
    expect(wrapper.find('.loading-container').exists()).toBe(false)
  })

  it('offers a retry when the first load fails', async () => {
    contractsApi.getContract.mockResolvedValueOnce(null)
    const wrapper = await mountPage()
    expect(wrapper.find('.hero-c').exists()).toBe(false)
    await wrapper.get('[data-testid="retry-contract"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.hero-c').exists()).toBe(true)
  })
})
