import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { computed, watch, onMounted } from 'vue'
import MembersNew from './new.vue'
import FormField from '../../../../../packages/ui/components/form/FormField.vue'
import FormTextarea from '../../../../../packages/ui/components/form/FormTextarea.vue'
import FormInput from '../../../../../packages/ui/components/form/FormInput.vue'
import FormRadioGroup from '../../../../../packages/ui/components/form/FormRadioGroup.vue'
import FormDatePicker from '../../../../../packages/ui/components/form/FormDatePicker.vue'
import FormSelect from '../../../../../packages/ui/components/form/FormSelect.vue'
import FormTagInput from '../../../../../packages/ui/components/form/FormTagInput.vue'
import { LABELS, MESSAGES, PAGES, VALIDATION } from '~/constants'

// vitest.setup.ts replaces computed/watch/onMounted with inert fakes for composable tests;
// a page test needs Vue's real reactivity.
vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onMounted', onMounted)

const mockPush = vi.fn()
const mockBack = vi.fn()
vi.stubGlobal('useRouter', () => ({ push: mockPush, back: mockBack }))
vi.stubGlobal('definePageMeta', vi.fn())

const mockCreateMember = vi.fn()
vi.stubGlobal('useMembers', () => ({ createMember: mockCreateMember }))

// Branch ids must be UUIDs to satisfy the member schema.
const BRANCH_1 = '11111111-1111-1111-1111-111111111111'
const BRANCH_2 = '22222222-2222-2222-2222-222222222222'
const mockBranches = ref([
  { id: BRANCH_1, name: '總店' },
  { id: BRANCH_2, name: '分店A' }
])
const mockFetchBranches = vi.fn()
vi.stubGlobal('useBranches', () => ({ branches: mockBranches, fetchBranches: mockFetchBranches }))

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.stubGlobal('useToast', () => toast)

// Real Zod validation, real useFormSubmit and the real @gym-nexus/ui form components are used.
async function mountPage() {
  const wrapper = mount(MembersNew, {
    global: {
      components: { FormField, FormInput, FormTextarea, FormRadioGroup, FormDatePicker, FormSelect, FormTagInput }
    }
  })
  await flushPromises()
  return wrapper
}

const byPlaceholder = (w: VueWrapper, placeholder: string) => w.find(`input[placeholder="${placeholder}"]`)
const fieldErrors = (w: VueWrapper) => w.findAll('.form-field-error').map(e => e.text())

async function fillRequired(w: VueWrapper) {
  await byPlaceholder(w, PAGES.MEMBERS.NAME_PLACEHOLDER).setValue('王小明')
  await byPlaceholder(w, '0912345678').setValue('0912345678')
}

async function submit(w: VueWrapper) {
  await w.find('form').trigger('submit')
  await flushPromises()
}

describe('members/new.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2024-11-15T10:00:00Z'))
    mockFetchBranches.mockResolvedValue(undefined)
    mockCreateMember.mockResolvedValue({ id: 'member-1' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('loads branches, defaulting to the first branch', async () => {
    const wrapper = await mountPage()

    expect(mockFetchBranches).toHaveBeenCalled()
    expect((wrapper.find('select').element as HTMLSelectElement).value).toBe(BRANCH_1)
  })

  it('submits the member in the backend camelCase shape and navigates to /members', async () => {
    const wrapper = await mountPage()
    await fillRequired(wrapper)
    await wrapper.findAll('button.radio-option').find(b => b.text() === LABELS.GENDER.FEMALE)!.trigger('click')
    await wrapper.find('input[type="date"]').setValue('1990-05-01')
    await wrapper.find('select').setValue(BRANCH_2)
    await byPlaceholder(wrapper, 'email@example.com').setValue('a@example.com')
    await byPlaceholder(wrapper, '請輸入緊急聯絡人姓名').setValue('王媽媽')
    await byPlaceholder(wrapper, '例：175').setValue('168')
    await submit(wrapper)

    expect(mockCreateMember).toHaveBeenCalledWith({
      fullName: '王小明',
      phone: '0912345678',
      email: 'a@example.com',
      gender: 'FEMALE',
      birthday: '1990-05-01',
      height: 168,
      address: null,
      notes: null,
      branchId: BRANCH_2,
      emergencyContact: '王媽媽',
      emergencyPhone: null,
      tags: [],
      joinDate: '2024-11-15'
    })
    expect(mockCreateMember.mock.calls[0]![0]).not.toHaveProperty('idNumber')
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.MEMBER_CREATED)
    expect(mockPush).toHaveBeenCalledWith('/members')
  })

  it('sends empty optional fields as null', async () => {
    const wrapper = await mountPage()
    await fillRequired(wrapper)
    await submit(wrapper)

    expect(mockCreateMember).toHaveBeenCalledWith(expect.objectContaining({
      email: null,
      gender: null,
      birthday: null,
      emergencyContact: null,
      emergencyPhone: null
    }))
  })

  it('sends optional ID, address and internal notes, but never a blank ID', async () => {
    const page = await mountPage()
    await fillRequired(page)
    const id = page.get('input[aria-label="身分證號"]')
    expect(id.attributes('autocomplete')).toBe('off')
    await id.setValue('A123456789')
    await page.get('input[aria-label="地址"]').setValue('測試路 3 號')
    await page.get('textarea').setValue('僅供櫃檯')
    expect(page.text()).toContain('僅供內部參考，會員與教練看不到')
    await submit(page)
    expect(mockCreateMember).toHaveBeenCalledWith(expect.objectContaining({
      idNumber: 'A123456789', address: '測試路 3 號', notes: '僅供櫃檯'
    }))
  })

  it('shows validation errors and does not submit', async () => {
    const wrapper = await mountPage()
    await byPlaceholder(wrapper, PAGES.MEMBERS.NAME_PLACEHOLDER).setValue('王')
    await byPlaceholder(wrapper, '0912345678').setValue('12ab')
    await submit(wrapper)

    expect(mockCreateMember).not.toHaveBeenCalled()
    expect(fieldErrors(wrapper)).toEqual(expect.arrayContaining([VALIDATION.NAME_MIN, VALIDATION.PHONE_INVALID]))
  })

  it('stays on the page without a success toast when creation fails', async () => {
    // createMember resolves null after it has already shown the backend's reason
    mockCreateMember.mockResolvedValue(null)
    const wrapper = await mountPage()
    await fillRequired(wrapper)
    await submit(wrapper)

    expect(wrapper.find('.submit-error').text()).toBe(MESSAGES.ERRORS.MEMBER_CREATE_FAILED)
    expect(toast.success).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })
})
