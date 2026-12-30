import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, onMounted, watch } from 'vue'
import ContractNew from './new.vue'
import { MESSAGES, PAGES } from '~/constants'
import type { Branch } from '~/types/schema'
import type { ApiMember } from '~/composables/useMembers'
import type { Plan } from '~/composables/usePlans'

// vitest.setup.ts replaces computed/watch/onMounted with inert fakes for composable tests;
// a page test needs Vue's real reactivity.
vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onMounted', onMounted)

const mockPush = vi.fn()
const mockBack = vi.fn()
const mockRoute: { query: Record<string, string> } = { query: {} }
vi.stubGlobal('useRoute', () => mockRoute)
vi.stubGlobal('useRouter', () => ({ push: mockPush, back: mockBack }))
vi.stubGlobal('definePageMeta', vi.fn())

const mockCreateContract = vi.fn()
const mockSignContract = vi.fn()
const mockFetchMembers = vi.fn()
const mockGetMember = vi.fn()
const mockFetchPlans = vi.fn()
const mockFetchBranches = vi.fn()
const mockMembers = ref<Partial<ApiMember>[]>([])
const mockPlans = ref<Partial<Plan>[]>([])
const mockBranches = ref<Partial<Branch>[]>([])
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }

vi.stubGlobal('useContracts', () => ({ createContract: mockCreateContract, signContract: mockSignContract }))
vi.stubGlobal('useMembers', () => ({ fetchMemberOptions: mockFetchMembers, getMember: mockGetMember }))
vi.stubGlobal('useEmployees', () => ({ fetchAllEmployees: async () => [{ id: 'seller', fullName: '王小文', employeeCode: 'E1' }] }))
vi.stubGlobal('usePlans', () => ({ plans: mockPlans, fetchPlans: mockFetchPlans }))
vi.stubGlobal('useBranches', () => ({ branches: mockBranches, fetchBranches: mockFetchBranches }))
vi.stubGlobal('useToast', () => toast)

const SIGNATURE = 'data:image/png;base64,signed'

// The page lazy-loads SignaturePad; the stub only has to forward v-model.
const SignaturePadStub = defineComponent({
  name: 'SignaturePadStub',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup: () => () => h('div', { class: 'signature-pad-stub' })
})

const dateFormatter = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: 'long', day: 'numeric' })
const fmt = (iso: string) => dateFormatter.format(new Date(iso))

async function mountPage() {
  const wrapper = mount(ContractNew, {
    global: { stubs: { LazySignaturePad: SignaturePadStub } }
  })
  await flushPromises()
  return wrapper
}

const selects = (w: VueWrapper) => {
  const [member, plan, branch] = w.findAll('select')
  return { member: member!, plan: plan!, branch: branch! }
}
const nextButton = (w: VueWrapper) => w.find('button.btn-primary[type="button"]')
const errorTexts = (w: VueWrapper) => w.findAll('.error-text').map(e => e.text())

async function fillStep1(w: VueWrapper, planId = 'plan-year') {
  const s = selects(w)
  await s.member.setValue('member-1')
  await s.plan.setValue(planId)
}

async function goToStep3(w: VueWrapper, planId?: string) {
  await fillStep1(w, planId)
  await nextButton(w).trigger('click')
  await nextButton(w).trigger('click')
}

describe('contracts/new.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Only fake Date so flushPromises/timers keep working; "today" is fixed.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2024-11-15T10:00:00Z'))
    mockRoute.query = {}
    mockMembers.value = [
      { id: 'member-1', fullName: '張三', memberCode: 'M001' },
      { id: 'member-2', fullName: '李四', memberCode: 'M002' }
    ]
    mockPlans.value = [
      { id: 'plan-year', name: '年卡方案', price: 30000, planType: 'TIME_BASED', durationMonths: 12, allowPause: true, allowTransfer: true },
      { id: 'plan-month', name: '月卡方案', price: 3000, planType: 'TIME_BASED', durationMonths: 1, allowPause: false, allowTransfer: false },
      { id: 'plan-count', name: '計次方案', price: 5000, planType: 'COUNT_BASED', classCounts: 10, daysPerCount: 10, durationMonths: 6, allowPause: false, allowTransfer: false }
    ]
    mockBranches.value = [
      { id: 'branch-1', name: '總店' },
      { id: 'branch-2', name: '分店A' }
    ]
    mockFetchMembers.mockResolvedValue(mockMembers.value)
    mockFetchPlans.mockResolvedValue(undefined)
    mockFetchBranches.mockResolvedValue(undefined)
    mockSignContract.mockResolvedValue({ id: 'contract-1', digitalSignature: 'file-1' })
    mockCreateContract.mockResolvedValue({ id: 'contract-1' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('initial load', () => {
    it('shows a loading state, fetches members/plans/branches, then shows the form', async () => {
      const wrapper = mount(ContractNew, { global: { stubs: { LazySignaturePad: SignaturePadStub } } })
      expect(wrapper.find('.loading-container').exists()).toBe(true)

      await flushPromises()

      expect(mockFetchMembers).toHaveBeenCalledOnce()
      // only plans that can still be sold
      expect(mockFetchPlans).toHaveBeenCalledWith({ activeOnly: true })
      expect(mockFetchBranches).toHaveBeenCalled()
      expect(wrapper.find('.loading-container').exists()).toBe(false)
      expect(wrapper.text()).toContain(PAGES.CONTRACTS.SELECT_MEMBER_PLAN)
    })

    it('defaults branch to the first branch and start date to today', async () => {
      const wrapper = await mountPage()
      expect((selects(wrapper).branch.element as HTMLSelectElement).value).toBe('branch-1')
      expect((wrapper.find('input[type="date"]').element as HTMLInputElement).value).toBe('2024-11-15')
    })

    it('pre-selects the member from the ?member= query', async () => {
      mockRoute.query = { member: 'member-2' }
      mockFetchMembers.mockResolvedValueOnce([mockMembers.value[0]])
      mockGetMember.mockResolvedValueOnce(mockMembers.value[1])
      const wrapper = await mountPage()
      expect(mockGetMember).toHaveBeenCalledWith('member-2')
      expect((selects(wrapper).member.element as HTMLSelectElement).value).toBe('member-2')
    })
  })

  describe('step 1 validation', () => {
    it('blocks advancing and shows errors when member and plan are missing', async () => {
      const wrapper = await mountPage()
      await nextButton(wrapper).trigger('click')

      expect(errorTexts(wrapper)).toEqual(expect.arrayContaining([
        PAGES.CONTRACTS.ERROR_SELECT_MEMBER,
        PAGES.CONTRACTS.ERROR_SELECT_PLAN
      ]))
      expect(wrapper.text()).toContain(PAGES.CONTRACTS.SELECT_MEMBER_PLAN)
      expect(wrapper.text()).not.toContain(PAGES.CONTRACTS.CONFIRM_CONTRACT_INFO)
    })

    it('requires a branch and a start date', async () => {
      const wrapper = await mountPage()
      await fillStep1(wrapper)
      await selects(wrapper).branch.setValue('')
      await wrapper.find('input[type="date"]').setValue('')
      await nextButton(wrapper).trigger('click')

      expect(errorTexts(wrapper)).toEqual([
        PAGES.CONTRACTS.ERROR_SELECT_BRANCH,
        PAGES.CONTRACTS.ERROR_SELECT_START_DATE
      ])
    })

    it('uses the count term for the preview and confirmation as the start date changes', async () => {
      const wrapper = await mountPage()
      await fillStep1(wrapper, 'plan-count')
      const preview = wrapper.find('.plan-preview')
      expect(preview.text()).toContain('計次方案')
      expect(preview.text()).toContain('有效期限')
      expect(preview.text()).toContain('100 天')
      expect(preview.text()).toContain(fmt('2025-02-23'))
      expect(preview.text()).not.toContain('6 個月')
      await wrapper.get('input[type="date"]').setValue('2027-01-01')
      expect(preview.text()).toContain(fmt('2027-04-11'))
      await nextButton(wrapper).trigger('click')
      expect(wrapper.get('.contract-summary').text()).toContain(fmt('2027-04-11'))
    })
  })

  describe('step 2 (confirm)', () => {
    it('shows member, plan and computed contract period, with amount pre-filled from the plan price', async () => {
      const wrapper = await mountPage()
      await fillStep1(wrapper, 'plan-year')
      await nextButton(wrapper).trigger('click')

      const summary = wrapper.find('.contract-summary').text()
      expect(summary).toContain('張三')
      expect(summary).toContain('M001')
      expect(summary).toContain('年卡方案')
      expect(summary).toContain(`${fmt('2024-11-15')} ~ ${fmt('2025-11-15')}`)
      expect((wrapper.find('input[type="number"]').element as HTMLInputElement).value).toBe('30000')
      expect(wrapper.find('.total-value').text()).toBe('NT$30,000')
    })

    it('updates the amount when the plan changes', async () => {
      const wrapper = await mountPage()
      await fillStep1(wrapper, 'plan-year')
      await selects(wrapper).plan.setValue('plan-month')
      await nextButton(wrapper).trigger('click')
      expect(wrapper.find('.total-value').text()).toBe('NT$3,000')
    })

    it('rejects a non-positive amount', async () => {
      const wrapper = await mountPage()
      await fillStep1(wrapper)
      await nextButton(wrapper).trigger('click')
      await wrapper.find('input[type="number"]').setValue(0)
      await nextButton(wrapper).trigger('click')

      expect(errorTexts(wrapper)).toContain(PAGES.CONTRACTS.ERROR_AMOUNT_POSITIVE)
      expect(wrapper.text()).toContain(PAGES.CONTRACTS.CONFIRM_CONTRACT_INFO)
    })

    it('can go back to step 1 keeping the selection', async () => {
      const wrapper = await mountPage()
      await fillStep1(wrapper)
      await nextButton(wrapper).trigger('click')
      await wrapper.find('button.btn-ghost').trigger('click')

      expect(wrapper.text()).toContain(PAGES.CONTRACTS.SELECT_MEMBER_PLAN)
      expect((selects(wrapper).plan.element as HTMLSelectElement).value).toBe('plan-year')
    })
  })

  describe('step 3 (sign and submit)', () => {
    it('refuses to submit without a signature', async () => {
      const wrapper = await mountPage()
      await goToStep3(wrapper)
      await wrapper.find('form').trigger('submit')
      await flushPromises()

      expect(errorTexts(wrapper)).toContain(PAGES.CONTRACTS.ERROR_SIGNATURE_REQUIRED)
      expect(mockCreateContract).not.toHaveBeenCalled()
    })

    it('saves an unsigned draft and opens its detail page', async () => {
      const wrapper = await mountPage()
      await goToStep3(wrapper)
      await wrapper.findAll('button').find(button => button.text() === '先存草稿')!.trigger('click')
      await flushPromises()
      expect(mockCreateContract).toHaveBeenCalledTimes(1)
      expect(mockSignContract).not.toHaveBeenCalled()
      expect(mockPush).toHaveBeenCalledWith('/contracts/contract-1')
    })

    it('posts the backend schema (camelCase, no derived fields) and opens the new DRAFT contract', async () => {
      const wrapper = await mountPage()
      await wrapper.get('#sales-person').setValue('seller')
      await goToStep3(wrapper, 'plan-year')
      const [memberPad, representativePad] = wrapper.findAllComponents(SignaturePadStub)
      memberPad!.vm.$emit('update:modelValue', SIGNATURE)
      representativePad!.vm.$emit('update:modelValue', `${SIGNATURE}-rep`)
      await wrapper.find('form').trigger('submit')
      await flushPromises()

      // Exactly the keys of createContractSchema in backend/src/routes/contracts.ts;
      // endDate / remainingCounts / status are derived by the backend.
      expect(mockCreateContract).toHaveBeenCalledWith({
        memberId: 'member-1',
        salesPersonId: 'seller',
        planId: 'plan-year',
        branchId: 'branch-1',
        startDate: '2024-11-15',
        totalAmount: 30000,
        notes: null
      })
      // the drawn signature is stored on the new contract (R2 + digital_signature)
      expect(mockSignContract).toHaveBeenCalledWith('contract-1', SIGNATURE, `${SIGNATURE}-rep`)
      expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.CONTRACT_CREATED)
      expect(mockPush).toHaveBeenCalledWith('/contracts/contract-1')
    })

    it('still opens the DRAFT, with a warning, when the signature fails to save', async () => {
      mockSignContract.mockResolvedValue(null)
      const wrapper = await mountPage()
      await wrapper.get('#sales-person').setValue('seller')
      await goToStep3(wrapper, 'plan-year')
      for (const pad of wrapper.findAllComponents(SignaturePadStub)) pad.vm.$emit('update:modelValue', SIGNATURE)
      await wrapper.find('form').trigger('submit')
      await flushPromises()

      expect(toast.success).not.toHaveBeenCalled()
      expect(toast.warning).toHaveBeenCalledWith(PAGES.CONTRACTS.SIGNATURE_SAVE_FAILED_AFTER_CREATE)
      expect(mockPush).toHaveBeenCalledWith('/contracts/contract-1')
    })

    it('sends a camelCase body for a COUNT_BASED plan', async () => {
      const wrapper = await mountPage()
      await goToStep3(wrapper, 'plan-count')
      for (const pad of wrapper.findAllComponents(SignaturePadStub)) pad.vm.$emit('update:modelValue', SIGNATURE)
      await wrapper.find('form').trigger('submit')
      await flushPromises()

      expect(mockCreateContract).toHaveBeenCalledWith(expect.objectContaining({ planId: 'plan-count', totalAmount: 5000 }))
      const body = mockCreateContract.mock.calls[0]![0]
      expect(Object.keys(body).some(k => k.includes('_'))).toBe(false)
    })

    it('stays on the page with an error and does not toast success when creation fails', async () => {
      // createContract resolves null after it has already shown the backend's reason
      mockCreateContract.mockResolvedValue(null)
      const wrapper = await mountPage()
      await goToStep3(wrapper)
      for (const pad of wrapper.findAllComponents(SignaturePadStub)) pad.vm.$emit('update:modelValue', SIGNATURE)
      await wrapper.find('form').trigger('submit')
      await flushPromises()

      expect(wrapper.find('.submit-error').text()).toContain(PAGES.CONTRACTS.ERROR_CREATE_FAILED)
      expect(toast.success).not.toHaveBeenCalled()
      expect(mockSignContract).not.toHaveBeenCalled()
      expect(mockPush).not.toHaveBeenCalled()
      expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeUndefined()
    })
  })
})
