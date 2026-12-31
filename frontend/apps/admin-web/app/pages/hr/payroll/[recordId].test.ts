import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { computed, ref, onMounted, defineComponent } from 'vue'
import RecordPage from './[recordId].vue'
import FormField from '../../../../../../packages/ui/components/form/FormField.vue'
import FormInput from '../../../../../../packages/ui/components/form/FormInput.vue'
import FormTextarea from '../../../../../../packages/ui/components/form/FormTextarea.vue'

// vitest.setup.ts replaces computed/onMounted with inert fakes for composable tests;
// a page test needs Vue's real reactivity.
vi.stubGlobal('computed', computed)
vi.stubGlobal('ref', ref)
vi.stubGlobal('onMounted', onMounted)
vi.stubGlobal('definePageMeta', vi.fn())
vi.stubGlobal('useRoute', () => ({ params: { recordId: 'rec-1' } }))

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.stubGlobal('useToast', () => toast)
vi.stubGlobal('useConfirm', () => ({ confirm: vi.fn().mockResolvedValue(true) }))

const record = ref<Record<string, unknown> | null>(null)
const mockApprove = vi.fn()
const mockPaid = vi.fn()
const mockFetchRecord = vi.fn()
const mockUpdate = vi.fn()
const canManage = ref(true)
const canView = ref(true)
const actor = ref({ employeeId: 'other', role: 'hr' })
vi.stubGlobal('useAuth', () => ({ user: actor }))

vi.mock('~/composables/hr', () => ({
  usePayroll: () => ({
    currentSalaryRecord: record,
    isLoading: ref(false),
    fetchSalaryRecord: mockFetchRecord,
    updateSalaryRecord: mockUpdate,
    approveSalary: mockApprove,
    markAsPaid: mockPaid,
    getStatusLabel: (s: string) => s,
    getStatusVariant: () => 'default',
    formatCurrency: (n: number) => `NT$${n}`
  }),
  useHrAccess: () => ({ canViewPayroll: canView, canWritePayroll: canManage, canPay: canManage })
}))

const PageHeader = defineComponent({
  props: { title: { type: String, default: '' } },
  template: '<header><h1>{{ title }}</h1><slot name="actions" /></header>'
})
const stubs = {
  PageContainer: defineComponent({ template: '<div><slot /></div>' }),
  PageHeader,
  EmptyState: defineComponent({ props: { title: String }, template: '<div class="empty-state">{{ title }}</div>' }),
  LoadingState: true,
  AppAvatar: true,
  AppBadge: true
}

const makeRecord = (status: string) => ({
  id: 'rec-1',
  employee_id: 'e1',
  employee: { id: 'e1', full_name: '張三', employee_code: 'E00001' },
  period: '2026-01',
  base_salary: 45000,
  overtime_hours: 0,
  overtime_pay: 0,
  commission: 0,
  bonus: 0,
  deductions: 0,
  net_salary: 45000,
  hourly_rate: 187.5,
  notes: null,
  status
})

const mountPage = async () => {
  const wrapper = mount(RecordPage, { global: { components: { FormField, FormInput, FormTextarea }, stubs } })
  await flushPromises()
  return wrapper
}

const clickButton = async (wrapper: ReturnType<typeof mount>, text: string) => {
  const button = wrapper.findAll('button').find(b => b.text().includes(text))
  expect(button, `button "${text}"`).toBeTruthy()
  await button!.trigger('click')
  await flushPromises()
}

describe('hr/payroll/[recordId].vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    canManage.value = true
    canView.value = true
    actor.value = { employeeId: 'other', role: 'hr' }
    record.value = makeRecord('PENDING')
    mockFetchRecord.mockResolvedValue(undefined)
    mockApprove.mockResolvedValue(undefined)
    mockPaid.mockResolvedValue(undefined)
  })

  it('approves, toasts success and refetches the record', async () => {
    const wrapper = await mountPage()
    mockFetchRecord.mockClear()
    await clickButton(wrapper, '核准')

    expect(mockApprove).toHaveBeenCalledWith('rec-1')
    expect(toast.success).toHaveBeenCalledWith('薪資已核准')
    expect(mockFetchRecord).toHaveBeenCalledWith('rec-1')
  })

  it('disables approval while it is in flight and writes only once', async () => {
    let finish!: () => void
    mockApprove.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
    const wrapper = await mountPage()
    await clickButton(wrapper, '核准')
    const button = wrapper.findAll('button').find(b => b.text() === '核准中…')!
    expect(button.attributes('disabled')).toBeDefined()
    expect(record.value!.status).toBe('PENDING')
    await button.trigger('click')
    finish()
    await flushPromises()
    expect(mockApprove).toHaveBeenCalledTimes(1)
    expect(record.value!.status).toBe('APPROVED')
  })

  it('never shows the slip left over from another record', async () => {
    record.value = { ...makeRecord('PENDING'), id: 'rec-0' }
    const wrapper = await mountPage()
    expect(wrapper.text()).not.toContain('張三')
  })

  it('shows the backend error and no success toast when approving fails', async () => {
    mockApprove.mockRejectedValue(new Error('此記錄無法核准'))
    const wrapper = await mountPage()
    await clickButton(wrapper, '核准')

    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('此記錄無法核准')
  })

  it('saves only the amounts that were changed, so an untouched commission stays automatic', async () => {
    actor.value.role = 'manager'
    record.value = { ...makeRecord('PENDING'), commission: 75, notes: 'n' }
    const wrapper = await mountPage()
    await clickButton(wrapper, '調整')
    await wrapper.get('input[aria-label="獎金"]').setValue('500')
    await clickButton(wrapper, '儲存變更')

    expect(mockUpdate).toHaveBeenCalledWith('rec-1', { bonus: 500 })
  })

  it('shows the backend error when marking as paid fails', async () => {
    record.value = makeRecord('APPROVED')
    mockPaid.mockRejectedValue(new Error('權限不足'))
    const wrapper = await mountPage()
    await clickButton(wrapper, '標記已發放')

    expect(mockPaid).toHaveBeenCalledWith('rec-1')
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('權限不足')
  })

  it('lets managers adjust and approve another employee’s pending record', async () => {
    actor.value.role = 'manager'
    const wrapper = await mountPage()
    expect(mockFetchRecord).toHaveBeenCalledWith('rec-1')
    expect(wrapper.text()).toContain('張三')
    expect(wrapper.findAll('button').some(button => button.text() === '調整')).toBe(true)
    expect(wrapper.findAll('button').some(button => button.text() === '核准')).toBe(true)
  })

  it('shows HR the attendance inputs and approval action while protecting editable amounts', async () => {
    record.value = { ...makeRecord('PENDING'), work_days: 17, leave_days: { sick: 1.5 } }
    const wrapper = await mountPage()
    expect(wrapper.text()).toContain('17 天')
    expect(wrapper.text()).toContain('病假 1.5 天')
    expect(wrapper.findAll('button').some(button => button.text() === '調整')).toBe(false)
    expect(wrapper.findAll('button').some(button => button.text() === '核准')).toBe(true)
  })

  it('hides adjustment and approval on the actor’s own record', async () => {
    actor.value.employeeId = 'e1'
    const wrapper = await mountPage()
    expect(wrapper.findAll('button').some(button => button.text() === '核准' || button.text() === '調整')).toBe(false)
  })

  it('allows a manager to approve their own salary while keeping adjustments unavailable', async () => {
    actor.value = { employeeId: 'e1', role: 'manager' }
    const wrapper = await mountPage()
    expect(wrapper.findAll('button').some(button => button.text() === '調整')).toBe(false)
    await clickButton(wrapper, '核准')
    expect(mockApprove).toHaveBeenCalledWith('rec-1')
  })

  it('hides payroll data from staff without read access', async () => {
    canView.value = false
    canManage.value = false
    const wrapper = await mountPage()

    expect(wrapper.find('.empty-state').text()).toBe('無權限')
    expect(mockFetchRecord).not.toHaveBeenCalled()
  })
})
