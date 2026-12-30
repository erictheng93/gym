import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { computed, watch, onMounted } from 'vue'
import PlansNew from './new.vue'
import PlansEdit from './[planId]/edit.vue'
import { LABELS, MESSAGES, PAGES, STATUS, VALIDATION } from '~/constants'

// vitest.setup.ts replaces computed/watch/onMounted with inert fakes for composable tests;
// a page test needs Vue's real reactivity.
vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onMounted', onMounted)

const mockPush = vi.fn()
const mockBack = vi.fn()
vi.stubGlobal('useRouter', () => ({ push: mockPush, back: mockBack }))
vi.stubGlobal('definePageMeta', vi.fn())

const mockCreatePlan = vi.fn()
const mockUpdatePlan = vi.fn()
vi.stubGlobal('useRoute', () => ({ params: { planId: 'plan-1' } }))
vi.stubGlobal('usePlans', () => ({
  createPlan: mockCreatePlan,
  updatePlan: mockUpdatePlan,
  getPlan: async () => ({
    id: 'plan-1', name: '十堂課', code: 'PT-10', planType: 'COUNT_BASED', price: 5000,
    classCounts: 10, daysPerCount: 10, groupSize: 3, isActive: true, allowTransfer: true,
    includesGroupClasses: true, allowPause: true
  })
}))

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.stubGlobal('useToast', () => toast)

// Real Zod validation (createPlanSchema), the real form -> API mapping
// (planFormToInput) and real useFormSubmit are used.

const nameInput = (w: VueWrapper) => w.find(`input[placeholder="${PAGES.PLANS.PLAN_NAME_PLACEHOLDER}"]`)
const codeInput = (w: VueWrapper) => w.find(`input[placeholder="${PAGES.PLANS.PLAN_CODE_PLACEHOLDER}"]`)
const numberInputs = (w: VueWrapper) => w.findAll('input[type="number"]')
const errorTexts = (w: VueWrapper) => w.findAll('.field__error').map(e => e.text())

async function submit(w: VueWrapper) {
  await w.find('form').trigger('submit')
  await flushPromises()
}

describe('plans/new.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCreatePlan.mockResolvedValue({ id: 'plan-1' })
  })

  it('creates a TIME_BASED plan in the POST /membership-plans body shape, then navigates to /plans', async () => {
    const wrapper = mount(PlansNew)
    expect(wrapper.text()).not.toContain('每堂可退費天數')
    await nameInput(wrapper).setValue('  半年方案  ')
    await codeInput(wrapper).setValue(' HALF-6 ')
    const [price, duration] = numberInputs(wrapper)
    await price!.setValue(12000)
    await duration!.setValue(6)
    await wrapper.find('textarea').setValue('   ')
    await submit(wrapper)

    // exactly the backend zod schema: camelCase, required code + planType, isActive flag,
    // and no classCounts at all (the backend field is optional, not nullable)
    expect(mockCreatePlan).toHaveBeenCalledWith({
      name: '半年方案',
      code: 'HALF-6',
      planType: 'TIME_BASED',
      price: 12000,
      durationMonths: 6,
      description: '',
      allowTransfer: false,
      includesGroupClasses: true,
      allowPause: true,
      isActive: true
    })
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.PLAN_CREATED)
    expect(mockPush).toHaveBeenCalledWith('/plans')
  })

  it('creates a COUNT_BASED plan with class count and no duration', async () => {
    const wrapper = mount(PlansNew)
    await wrapper.findAll('.segmented button').find(b => b.text() === LABELS.CONTRACT_TYPE.COUNT_BASED)!.trigger('click')
    expect(wrapper.text()).toContain(PAGES.PLANS.CLASS_COUNTS)
    expect(wrapper.text()).not.toContain(PAGES.PLANS.DURATION_MONTHS)

    await nameInput(wrapper).setValue('十堂課')
    await codeInput(wrapper).setValue('PT-10')
    expect(wrapper.text()).toContain('每堂可退費天數')
    expect(wrapper.text()).toContain('10 堂，70 天內可退費')
    expect(wrapper.get('label[for="plan-group-size"]').text()).toBe('上課人數')
    const size = wrapper.get<HTMLSelectElement>('#plan-group-size')
    expect(size.element.value).toBe('1')
    expect(size.findAll('option').map(o => o.text())).toEqual(['一對一', '一對二', '一對三', '一對四'])
    await size.setValue('2')
    expect(wrapper.get('.preview').text()).toContain('一對二')
    const [price, counts, days] = numberInputs(wrapper)
    await price!.setValue(5000)
    await counts!.setValue(20)
    expect(wrapper.text()).toContain('20 堂，140 天內可退費')
    await counts!.setValue(10)
    await days!.setValue(10)
    expect(wrapper.text()).toContain('10 堂，100 天內可退費')
    await wrapper.get(`[aria-label="${PAGES.PLANS.ALLOW_TRANSFER}"]`).trigger('click')
    // Class packs always spend a credit, so the coverage switch is only offered for time-based plans.
    expect(wrapper.find('[aria-label="包含團課"]').exists()).toBe(false)
    await submit(wrapper)

    const body = mockCreatePlan.mock.calls[0]![0]
    expect(body).toMatchObject({ planType: 'COUNT_BASED', classCounts: 10, daysPerCount: 10, allowTransfer: true })
    expect(body).toHaveProperty('groupSize', 2)
    expect(body).not.toHaveProperty('durationMonths')
    expect(Object.keys(body).some(k => k.includes('_'))).toBe(false)
  })

  it('only validates the days field while creating a count-based plan', async () => {
    const wrapper = mount(PlansNew)
    await nameInput(wrapper).setValue('體驗方案')
    await codeInput(wrapper).setValue('TRIAL')
    await numberInputs(wrapper)[0]!.setValue(500)
    const types = wrapper.findAll('.segmented button')
    await types.find(b => b.text() === LABELS.CONTRACT_TYPE.COUNT_BASED)!.trigger('click')
    await wrapper.get('#plan-classes').setValue(1)
    const days = wrapper.get('#plan-days-per-count')
    for (const value of ['', 0, 1.5, 366]) {
      await days.setValue(value)
      await submit(wrapper)
      expect(wrapper.text()).not.toContain('NaN')
      expect(errorTexts(wrapper)).toHaveLength(1)
      expect(mockCreatePlan).not.toHaveBeenCalled()
    }
    await types.find(b => b.text() === LABELS.CONTRACT_TYPE.TIME_BASED)!.trigger('click')
    await submit(wrapper)
    expect(mockCreatePlan.mock.calls[0]![0]).not.toHaveProperty('daysPerCount')
    expect(mockCreatePlan.mock.calls[0]![0]).not.toHaveProperty('groupSize')
  })

  it('sends isActive=false for a plan created as disabled', async () => {
    const wrapper = mount(PlansNew)
    await nameInput(wrapper).setValue('舊方案')
    await codeInput(wrapper).setValue('OLD')
    await numberInputs(wrapper)[0]!.setValue(1000)
    await wrapper.findAll('.segmented button').find(b => b.text() === STATUS.DISABLED)!.trigger('click')
    await submit(wrapper)

    expect(mockCreatePlan).toHaveBeenCalledWith(expect.objectContaining({ isActive: false }))
  })

  it('requires an explicit price and accepts a free plan', async () => {
    const wrapper = mount(PlansNew)
    await nameInput(wrapper).setValue('免費體驗')
    await codeInput(wrapper).setValue('FREE')
    await submit(wrapper)
    expect(mockCreatePlan).not.toHaveBeenCalled()
    expect(errorTexts(wrapper)).toContain(VALIDATION.REQUIRED)

    await numberInputs(wrapper)[0]!.setValue(0)
    await submit(wrapper)
    expect(mockCreatePlan).toHaveBeenCalledWith(expect.objectContaining({ price: 0 }))
  })

  it('requires a plan code (the backend rejects a plan without one)', async () => {
    const wrapper = mount(PlansNew)
    await nameInput(wrapper).setValue('月卡')
    await numberInputs(wrapper)[0]!.setValue(1000)
    await submit(wrapper)

    expect(mockCreatePlan).not.toHaveBeenCalled()
    expect(errorTexts(wrapper)).toContain(PAGES.PLANS.ERROR_CODE_REQUIRED)
  })

  it('shows Zod validation errors and does not submit an invalid form', async () => {
    const wrapper = mount(PlansNew)
    await nameInput(wrapper).setValue('A')
    await numberInputs(wrapper)[0]!.setValue(-1)
    await submit(wrapper)

    expect(mockCreatePlan).not.toHaveBeenCalled()
    expect(errorTexts(wrapper)).toEqual(expect.arrayContaining([
      VALIDATION.NAME_MIN,
      '價格不可為負數'
    ]))
  })

  it('rejects a TIME_BASED plan without a positive duration', async () => {
    const wrapper = mount(PlansNew)
    await nameInput(wrapper).setValue('月卡')
    await codeInput(wrapper).setValue('M1')
    const [price, duration] = numberInputs(wrapper)
    await price!.setValue(1000)
    await duration!.setValue(0)
    await submit(wrapper)

    expect(mockCreatePlan).not.toHaveBeenCalled()
    expect(errorTexts(wrapper)).toContain(VALIDATION.DURATION_POSITIVE)
  })

  it('stays on the page without a success toast when createPlan fails', async () => {
    // createPlan resolves null after it has already shown the backend's reason
    mockCreatePlan.mockResolvedValue(null)
    const wrapper = mount(PlansNew)
    await nameInput(wrapper).setValue('月卡')
    await codeInput(wrapper).setValue('M1')
    await numberInputs(wrapper)[0]!.setValue(1000)
    await submit(wrapper)

    expect(wrapper.find('.submit-error').text()).toBe(PAGES.PLANS.ERROR_CREATE_FAILED)
    expect(toast.success).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })

  it('updates the live preview from the form', async () => {
    const wrapper = mount(PlansNew)
    expect(wrapper.find('.plan__name').text()).toBe('方案名稱')

    await nameInput(wrapper).setValue('年卡')
    await numberInputs(wrapper)[0]!.setValue(30000)
    await wrapper.get(`[aria-label="${PAGES.PLANS.ALLOW_PAUSE}"]`).trigger('click')

    expect(wrapper.find('.plan__name').text()).toBe('年卡')
    expect(wrapper.find('.plan__price b').text()).toBe('NT$30,000')
    expect(wrapper.find('.feat').text()).toContain('不可暫停')
  })

  it('goes back on cancel', async () => {
    const wrapper = mount(PlansNew)
    await wrapper.find('button.btn-tinted-gray').trigger('click')
    expect(mockBack).toHaveBeenCalled()
  })
})

describe('plans/[planId]/edit.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdatePlan.mockResolvedValue({ id: 'plan-1' })
  })

  it.each([['#plan-name', '教練課'], ['#plan-price', '6000']])('keeps the saved days when editing %s', async (selector, value) => {
    const wrapper = mount(PlansEdit)
    await flushPromises()
    expect(wrapper.text()).toContain('10 堂，100 天內可退費')
    expect(wrapper.get<HTMLSelectElement>('#plan-group-size').element.value).toBe('3')
    await wrapper.get(selector).setValue(value)
    await submit(wrapper)
    expect(mockUpdatePlan).toHaveBeenCalledWith('plan-1', expect.objectContaining({ daysPerCount: 10 }))
    expect(mockUpdatePlan.mock.calls[0]![1]).toHaveProperty('groupSize', 3)
  })

  it('keeps allowing existing long descriptions and durations on edit', async () => {
    const wrapper = mount(PlansEdit)
    await flushPromises()
    await wrapper.findAll('.segmented button').find(b => b.text() === LABELS.CONTRACT_TYPE.TIME_BASED)!.trigger('click')
    expect(wrapper.find('#plan-group-size').exists()).toBe(false)
    await wrapper.get('#plan-duration').setValue(121)
    await wrapper.get('#plan-desc').setValue('課'.repeat(501))
    await submit(wrapper)
    expect(mockUpdatePlan.mock.calls[0]![1]).toHaveProperty('groupSize', 1)
    expect(mockUpdatePlan).toHaveBeenCalledWith('plan-1', expect.objectContaining({ durationMonths: 121, description: '課'.repeat(501) }))
  })

  it('rejects blank days and terms longer than 3,650 days', async () => {
    const wrapper = mount(PlansEdit)
    await flushPromises()
    const days = wrapper.get('#plan-days-per-count')
    await days.setValue('')
    await submit(wrapper)
    expect(wrapper.text()).not.toContain('NaN')
    expect(errorTexts(wrapper)).toHaveLength(1)
    expect(mockUpdatePlan).not.toHaveBeenCalled()

    await days.setValue(365)
    await wrapper.get('#plan-classes').setValue(11)
    await submit(wrapper)
    expect(errorTexts(wrapper)).toContain('堂數 × 每堂可退費天數不可超過 3,650 天')
    expect(mockUpdatePlan).not.toHaveBeenCalled()

    await wrapper.get('#plan-classes').setValue(10)
    expect(wrapper.text()).toContain('10 堂，3650 天內可退費')
    expect(errorTexts(wrapper)).toEqual([])
    await submit(wrapper)
    expect(mockUpdatePlan).toHaveBeenCalledWith('plan-1', expect.objectContaining({ daysPerCount: 365 }))
  })
})
