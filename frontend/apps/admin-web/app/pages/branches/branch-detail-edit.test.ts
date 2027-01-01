import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { computed, watch, onMounted } from 'vue'
import BranchDetail from './[branchId]/index.vue'
import BranchEdit from './[branchId]/edit.vue'
import FormField from '../../../../../packages/ui/components/form/FormField.vue'
import FormInput from '../../../../../packages/ui/components/form/FormInput.vue'
import FormRadioGroup from '../../../../../packages/ui/components/form/FormRadioGroup.vue'
import { isBranchActive } from '~/composables/useBranches'
import { MESSAGES, PAGES } from '~/constants'

// vitest.setup.ts replaces computed/watch/onMounted with inert fakes for composable tests;
// a page test needs Vue's real reactivity.
vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onMounted', onMounted)

const BRANCH_ID = 'b0000000-0000-4000-8000-000000000002'

const mockPush = vi.fn()
vi.stubGlobal('useRouter', () => ({ push: mockPush, back: vi.fn() }))
vi.stubGlobal('useRoute', () => ({ params: { branchId: BRANCH_ID } }))
vi.stubGlobal('definePageMeta', vi.fn())
vi.stubGlobal('isBranchActive', isBranchActive)
const actor = { value: { role: 'admin' } }
vi.stubGlobal('useAuth', () => ({ user: actor }))

// Backend GET /api/branches/:id row: camelCase `taxId`, status 'published' | 'archived'
const branch = {
  id: BRANCH_ID,
  status: 'published',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  name: '信義店',
  code: 'XINYI-AB12',
  type: 'BRANCH',
  address: '台北市信義區',
  phone: '02-12345678',
  taxId: '12345678',
  settings: { openingHours: { weekday: '09:00-22:00', holiday: '公休' } },
  tenantId: 't0000000-0000-4000-8000-000000000001',
  stats: { employeeCount: 1, memberCount: 10 }
}
const branchEmployee = {
  id: 'e0000000-0000-4000-8000-000000000001',
  fullName: '張三',
  jobTitle: { id: 'a-1', name: '教練' },
  status: 'ACTIVE'
}

const mockFetchBranch = vi.fn()
const mockFetchBranchEmployees = vi.fn()
const mockUpdateBranch = vi.fn()
const mockDeleteBranch = vi.fn()
vi.stubGlobal('useBranches', () => ({
  fetchBranch: mockFetchBranch,
  fetchBranchEmployees: mockFetchBranchEmployees,
  updateBranch: mockUpdateBranch,
  deleteBranch: mockDeleteBranch
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.stubGlobal('useToast', () => toast)

async function mountPage(component: typeof BranchDetail | typeof BranchEdit) {
  const wrapper = mount(component, { global: { components: { FormField, FormInput, FormRadioGroup }, stubs: { NuxtLink: { template: '<a><slot /></a>' }, Teleport: true } } })
  await flushPromises()
  return wrapper
}

describe('branches/[branchId].vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFetchBranch.mockResolvedValue({ ...branch })
    mockFetchBranchEmployees.mockResolvedValue([branchEmployee])
  })

  const clickArchive = async (w: VueWrapper) => {
    await w.find('[data-testid="archive-btn"]').trigger('click')
    await w.find('[data-testid="archive-confirm"]').trigger('click')
    await flushPromises()
  }

  const clickDelete = async (w: VueWrapper) => {
    await w.find('[data-testid="delete-btn"]').trigger('click')
    await w.find('[data-testid="delete-confirm"]').trigger('click')
    await flushPromises()
  }

  it('shows the camelCase tax id and the employees from the API', async () => {
    const wrapper = await mountPage(BranchDetail)

    expect(wrapper.text()).toContain('12345678')
    expect(wrapper.text()).toContain('張三')
    expect(wrapper.text()).toContain('教練')
  })

  it('archives with the backend status vocabulary (published -> archived) and toasts on success', async () => {
    mockUpdateBranch.mockResolvedValue({ ...branch, status: 'archived' })
    const wrapper = await mountPage(BranchDetail)
    await clickArchive(wrapper)

    expect(mockUpdateBranch).toHaveBeenCalledWith(BRANCH_ID, { status: 'archived' })
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.BRANCH_ARCHIVED)
    expect(wrapper.text()).toContain(PAGES.BRANCHES.ACTIVATE_BRANCH)
  })

  it('shows the archive as pending and sends it once', async () => {
    mockUpdateBranch.mockReturnValue(new Promise(() => {}))
    const wrapper = await mountPage(BranchDetail)
    await clickArchive(wrapper)
    const confirm = wrapper.get<HTMLButtonElement>('[data-testid="archive-confirm"]')
    expect(confirm.element.disabled).toBe(true)
    expect(confirm.text()).toBe('處理中…')
    await confirm.trigger('click')
    expect(mockUpdateBranch).toHaveBeenCalledTimes(1)
  })

  it('does not toast success or flip the status when the archive request fails (updateBranch resolves null)', async () => {
    mockUpdateBranch.mockResolvedValue(null)
    const wrapper = await mountPage(BranchDetail)
    await clickArchive(wrapper)

    expect(mockUpdateBranch).toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain(PAGES.BRANCHES.ARCHIVE_BRANCH)
    expect(wrapper.text()).not.toContain(PAGES.BRANCHES.ACTIVATE_BRANCH)
  })

  it('does not toast success or redirect when the delete is refused (deleteBranch resolves false)', async () => {
    mockDeleteBranch.mockResolvedValue(false)
    const wrapper = await mountPage(BranchDetail)
    await clickDelete(wrapper)

    expect(mockDeleteBranch).toHaveBeenCalledWith(BRANCH_ID)
    expect(toast.success).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })

  it('toasts success and redirects after the backend archived the branch', async () => {
    mockDeleteBranch.mockResolvedValue(true)
    const wrapper = await mountPage(BranchDetail)
    await clickDelete(wrapper)

    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.BRANCH_DELETED)
    expect(mockPush).toHaveBeenCalledWith('/branches')
  })
})

describe('branches/[branchId]/edit.vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFetchBranch.mockResolvedValue({ ...branch })
    mockFetchBranchEmployees.mockResolvedValue([branchEmployee])
    mockUpdateBranch.mockResolvedValue(branch)
  })

  const submit = async (w: VueWrapper) => {
    await w.find('form').trigger('submit')
    await flushPromises()
  }

  it('loads taxId into the form and PATCHes it back as taxId (not tax_id) with status published', async () => {
    const wrapper = await mountPage(BranchEdit)
    const values = wrapper.findAll('input.input').map(i => (i.element as HTMLInputElement).value)
    expect(values).toContain('12345678')

    await submit(wrapper)

    expect(mockUpdateBranch).toHaveBeenCalledWith(BRANCH_ID, {
      name: '信義店',
      type: 'BRANCH',
      address: '台北市信義區',
      phone: '02-12345678',
      taxId: '12345678',
      status: 'published',
      openingHours: { weekday: '09:00-22:00', weekend: '', holiday: '公休' }
    })
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.BRANCH_UPDATED)
    expect(mockPush).toHaveBeenCalledWith(`/branches/${BRANCH_ID}`)
  })

  it('locks type and status for a manager and leaves them out of the PATCH; no archive / delete buttons', async () => {
    actor.value = { role: 'manager' }
    const edit = await mountPage(BranchEdit)
    expect(edit.findAll('.segmented button')).toHaveLength(4)
    expect(edit.findAll('.segmented button').every(b => b.attributes('disabled') !== undefined)).toBe(true)
    await submit(edit)
    expect(mockUpdateBranch.mock.calls[0]![1]).not.toHaveProperty('status')
    expect(mockUpdateBranch.mock.calls[0]![1]).not.toHaveProperty('type')

    const detail = await mountPage(BranchDetail)
    expect(detail.find('[data-testid="archive-btn"]').exists()).toBe(false)
    expect(detail.find('[data-testid="delete-btn"]').exists()).toBe(false)
    actor.value = { role: 'admin' }
  })

  it('shows no success toast and does not redirect when the update fails', async () => {
    mockUpdateBranch.mockResolvedValue(null)
    const wrapper = await mountPage(BranchEdit)
    await submit(wrapper)

    expect(toast.success).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="submit-error"]').text()).toBe(PAGES.BRANCHES.ERROR_UPDATE_FAILED)
  })
})
