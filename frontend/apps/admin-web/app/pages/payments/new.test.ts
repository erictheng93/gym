import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { computed, watch, onMounted } from 'vue'
import PaymentNew from './new.vue'
import { MESSAGES, PAGES } from '~/constants'
import type { PayableContract } from '~/composables/usePayments'

// vitest.setup.ts replaces computed/watch/onMounted with inert fakes for composable tests;
// a page test needs Vue's real reactivity.
vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onMounted', onMounted)

const mockPush = vi.fn()
const mockRoute: { query: Record<string, string> } = { query: {} }
vi.stubGlobal('useRoute', () => mockRoute)
vi.stubGlobal('useRouter', () => ({ push: mockPush, back: vi.fn() }))
vi.stubGlobal('definePageMeta', vi.fn())
const actor = ref({ role: 'manager' })
vi.stubGlobal('useAuth', () => ({ user: actor }))

const mockCreatePayment = vi.fn()
const mockFetchMemberContracts = vi.fn()
// GET /api/members answers in camelCase (backend MEMBER_RETURNING)
const mockMembers = ref([
  { id: 'member-1', fullName: '王小明', memberCode: 'M0001' },
  { id: 'member-2', fullName: '李小華', memberCode: 'M0002' }
])
const mockBranches = ref([
  { id: 'branch-1', name: '總店' },
  { id: 'branch-2', name: '信義店' }
])
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }

vi.stubGlobal('usePayments', () => ({
  createPayment: mockCreatePayment,
  fetchMemberContracts: mockFetchMemberContracts
}))
const mockOfContract = vi.fn()
vi.mock('~/composables/useReceivables', async importOriginal => ({
  ...await importOriginal<typeof import('~/composables/useReceivables')>(),
  useReceivables: () => ({ ofContract: mockOfContract })
}))
vi.stubGlobal('useMembers', () => ({ fetchMemberOptions: async () => mockMembers.value }))
vi.stubGlobal('useBranches', () => ({ branches: mockBranches, fetchBranches: vi.fn().mockResolvedValue(undefined) }))
vi.stubGlobal('useToast', () => toast)

const contract: PayableContract = {
  id: 'contract-1',
  contractNo: 'CT-2026-0001',
  status: 'ACTIVE',
  branchId: 'branch-2',
  totalAmount: 24000,
  paidAmount: 10000,
  paymentStatus: 'PARTIAL',
  displayPaymentStatus: 'PARTIAL',
  endDate: '2020-01-31',
  plan: { id: 'plan-1', name: '年約', planType: 'TIME_BASED' }
}

async function mountPage() {
  const wrapper = mount(PaymentNew)
  await flushPromises()
  return wrapper
}

const selects = (w: VueWrapper) => {
  const [member, contractSelect, branch] = w.findAll('select')
  return { member: member!, contract: contractSelect!, branch: branch! }
}

describe('payments/new.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-26T02:00:00Z'))
    mockRoute.query = {}
    mockFetchMemberContracts.mockResolvedValue([contract])
    mockCreatePayment.mockResolvedValue({ id: 'payment-1' })
    mockOfContract.mockResolvedValue([])
    actor.value = { role: 'manager' }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('lists members by their camelCase API fields', async () => {
    const wrapper = await mountPage()
    expect(selects(wrapper).member.text()).toContain('王小明 (M0001)')
  })

  it('only offers active contracts with an unpaid balance for income', async () => {
    mockFetchMemberContracts.mockResolvedValue([
      contract,
      ...['DRAFT', 'PAUSED', 'CANCELLED', 'EXPIRED', 'TRANSFERRED'].map(status => ({ ...contract, status, id: status })),
      { ...contract, id: 'paid', paidAmount: contract.totalAmount },
    ])
    const wrapper = await mountPage()
    await selects(wrapper).member.setValue('member-1')
    await flushPromises()
    const ids = selects(wrapper).contract.findAll('option').map(option => option.element.value).filter(Boolean)
    expect(ids).toEqual([contract.id])
    await wrapper.findAll('.seg-type button')[1]!.trigger('click')
    expect(selects(wrapper).contract.findAll('option').map(option => option.element.value).filter(Boolean))
      .toEqual([contract.id, 'paid'])
  })

  it('restores the preset fully paid contract only in refund mode', async () => {
    mockRoute.query = { member: 'member-1', contract: 'paid-2' }
    mockFetchMemberContracts.mockResolvedValue(['paid-1', 'paid-2'].map(id => ({
      ...contract, id, paymentStatus: 'PAID', paidAmount: contract.totalAmount
    })))
    const wrapper = await mountPage()
    const select = selects(wrapper).contract.element as HTMLSelectElement
    const [income, refund] = wrapper.findAll('.seg-type button')

    expect(select.value).toBe('')
    await refund!.trigger('click')
    expect(select.value).toBe('paid-2')
    await income!.trigger('click')
    expect(select.value).toBe('')
  })

  it('asks why a class pack is refunded after its deadline', async () => {
    mockRoute.query = { member: 'member-1', contract: 'contract-1' }
    mockFetchMemberContracts.mockResolvedValue([{ ...contract, plan: { id: 'plan-1', name: '10 堂', planType: 'COUNT_BASED' } }])
    const wrapper = await mountPage()
    const reason = () => wrapper.find('#pay-late-reason')
    expect(reason().exists()).toBe(false) // collecting money has no deadline
    await wrapper.findAll('.seg-type button')[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('2020-01-31')
    await wrapper.find('input[type="number"]').setValue(1000)
    await wrapper.find('form').trigger('submit')
    expect(mockCreatePayment).not.toHaveBeenCalled()
    await reason().setValue(' 停業 ')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(mockCreatePayment).toHaveBeenCalledWith(expect.objectContaining({ paymentType: 'REFUND', amount: 1000, lateReason: '停業' }))
  })

  it('refunds a membership after its end date without asking why', async () => {
    mockRoute.query = { member: 'member-1', contract: 'contract-1' }
    const wrapper = await mountPage()
    await wrapper.findAll('.seg-type button')[1]!.trigger('click')
    expect(wrapper.find('#pay-late-reason').exists()).toBe(false)
  })

  it('says a contract closed by a write-off is settled when refunding it', async () => {
    mockRoute.query = { member: 'member-1', contract: 'contract-1' }
    mockFetchMemberContracts.mockResolvedValue([{ ...contract, displayPaymentStatus: 'SETTLED' }])
    const wrapper = await mountPage()
    await wrapper.findAll('.seg-type button')[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="remaining-amount"]').text()).toBe('已結清')
  })

  it('loads the member contracts and pre-fills the unpaid balance and contract branch', async () => {
    const wrapper = await mountPage()
    await selects(wrapper).member.setValue('member-1')
    await flushPromises()

    expect(mockFetchMemberContracts).toHaveBeenCalledWith('member-1')
    expect((selects(wrapper).contract.element as HTMLSelectElement).value).toBe('contract-1')
    expect((wrapper.find('input[type="number"]').element as HTMLInputElement).value).toBe('14000')
    expect((selects(wrapper).branch.element as HTMLSelectElement).value).toBe('branch-2')
  })

  it('records the payment with exactly the backend createPaymentSchema fields', async () => {
    mockRoute.query = { member: 'member-1', contract: 'contract-1' }
    const wrapper = await mountPage()

    await wrapper.find('input[value="BANK_TRANSFER"]').setValue(true)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(mockCreatePayment).toHaveBeenCalledWith({
      contractId: 'contract-1',
      memberId: 'member-1',
      branchId: 'branch-2',
      amount: 14000,
      paymentMethod: 'BANK_TRANSFER',
      paymentType: 'INCOME',
      paymentDate: '2026-11-26',
      notes: null
    })
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.PAYMENT_CREATED)
    expect(mockPush).toHaveBeenCalledWith('/payments')
  })

  it('records a refund with paymentType REFUND', async () => {
    mockRoute.query = { member: 'member-1', contract: 'contract-1' }
    const wrapper = await mountPage()

    await wrapper.findAll('.seg-type button')[1]!.trigger('click')
    await wrapper.find('input[type="number"]').setValue(500)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(mockCreatePayment).toHaveBeenCalledWith(expect.objectContaining({ paymentType: 'REFUND', amount: 500 }))
  })

  it('requires a contract (the backend rejects payments without one)', async () => {
    mockFetchMemberContracts.mockResolvedValue([])
    mockRoute.query = { member: 'member-1' }
    const wrapper = await mountPage()

    expect(wrapper.text()).toContain(PAGES.PAYMENTS.NO_MEMBER_CONTRACTS)
    await wrapper.find('input[type="number"]').setValue(1000)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(mockCreatePayment).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain(PAGES.PAYMENTS.ERROR_SELECT_CONTRACT)
  })

  it('stays on the form and does not report success when the backend rejects it', async () => {
    mockCreatePayment.mockResolvedValue(null)
    mockRoute.query = { member: 'member-1', contract: 'contract-1' }
    const wrapper = await mountPage()

    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(toast.success).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
    expect(wrapper.find('.submit-error').text()).toContain(PAGES.PAYMENTS.ERROR_CREATE_FAILED)
  })

  describe('instalments', () => {
    const state = (id: string | null, dueDate: string | null, outstanding: string) =>
      ({ id, dueDate, amount: '7000.00', paid: '0.00', writtenOff: '0.00', outstanding, overdue: false })
    const options = (w: VueWrapper) => selects(w).contract.findAll('option').map(option => option.element.value).filter(Boolean)

    it('collects against the earliest unpaid instalment, up to what it still owes', async () => {
      mockOfContract.mockResolvedValue([state('r1', '2026-11-01', '0.00'), state('r2', '2026-12-01', '2500.00'), state('r3', '2027-01-01', '7000.00')])
      mockRoute.query = { member: 'member-1', contract: 'contract-1' }
      const wrapper = await mountPage()

      expect(wrapper.get('[data-testid="current-instalment"]').text()).toContain('第 2 期')
      expect(wrapper.get('[data-testid="current-instalment"]').text()).toContain('2026-12-01')
      expect(wrapper.get('[data-testid="remaining-amount"]').text()).toBe('NT$9,500')
      const amount = wrapper.find('input[type="number"]')
      expect((amount.element as HTMLInputElement).value).toBe('2500')

      await amount.setValue(2501)
      await wrapper.find('form').trigger('submit')
      expect(mockCreatePayment).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('這期最多可收 NT$2,500')

      await amount.setValue(2500)
      await wrapper.find('form').trigger('submit')
      await flushPromises()
      expect(mockCreatePayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 2500, receivableId: 'r2' }))
    })

    it('sends null for a balance that came back after an earlier receipt was voided', async () => {
      mockOfContract.mockResolvedValue([state(null, null, '1000.00'), state('r1', '2026-12-01', '7000.00')])
      mockRoute.query = { member: 'member-1', contract: 'contract-1' }
      const wrapper = await mountPage()
      expect(wrapper.get('[data-testid="current-instalment"]').text()).toContain('未排期')
      await wrapper.find('form').trigger('submit')
      await flushPromises()
      expect(mockCreatePayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 1000, receivableId: null }))
    })

    it('offers paused contracts with a schedule, and ended ones to managers only', async () => {
      mockFetchMemberContracts.mockResolvedValue(['ACTIVE', 'PAUSED', 'EXPIRED', 'CANCELLED', 'TRANSFERRED', 'DRAFT'].map(status => ({ ...contract, status, id: status })))
      mockOfContract.mockResolvedValue([state('r1', '2026-12-01', '7000.00')])
      mockRoute.query = { member: 'member-1' }
      expect(options(await mountPage())).toEqual(['ACTIVE', 'PAUSED', 'EXPIRED', 'CANCELLED'])
      actor.value = { role: 'staff' }
      expect(options(await mountPage())).toEqual(['ACTIVE', 'PAUSED'])
    })

    it('says a paused contract without a schedule cannot be collected, not that there is no contract', async () => {
      mockFetchMemberContracts.mockResolvedValue([{ ...contract, status: 'PAUSED' }])
      mockOfContract.mockResolvedValue([state(null, null, '14000.00')])
      mockRoute.query = { member: 'member-1', contract: 'contract-1' }
      const wrapper = await mountPage()
      expect(options(wrapper)).toEqual([])
      expect(wrapper.text()).not.toContain(PAGES.PAYMENTS.NO_MEMBER_CONTRACTS)
      expect(wrapper.text()).toContain('沒有可收款的合約')
    })

    it('reports instalments that could not be loaded', async () => {
      mockOfContract.mockRejectedValue(new Error('offline'))
      mockRoute.query = { member: 'member-1' }
      await mountPage()
      expect(toast.error).toHaveBeenCalledTimes(1)
    })

    it('does not offer a contract whose balance was written off', async () => {
      mockOfContract.mockResolvedValue([state('r1', '2026-12-01', '0.00')])
      mockRoute.query = { member: 'member-1' }
      expect(options(await mountPage())).toEqual([])
    })
  })
})
