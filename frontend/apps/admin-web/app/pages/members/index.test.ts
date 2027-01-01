import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, watch, onMounted, onBeforeUnmount } from 'vue'
import MembersIndex from './index.vue'
import { MESSAGES } from '~/constants'
import type { ApiMember } from '~/composables/useMembers'

vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onMounted', onMounted)
vi.stubGlobal('onBeforeUnmount', onBeforeUnmount)
vi.stubGlobal('definePageMeta', vi.fn())
const actor = ref({ role: 'manager' })
vi.stubGlobal('useAuth', () => ({ user: actor }))

// Two rows in the GET /api/members wire format
const base: ApiMember = {
  id: 'm-1',
  memberCode: 'M000001',
  fullName: '王小明',
  phone: '0912345678',
  email: null,
  gender: 'MALE',
  birthday: null,
  emergencyContact: null,
  emergencyPhone: null,
  branchId: 'branch-1',
  salesPersonId: null,
  status: 'ACTIVE',
  joinDate: '2026-11-01',
  tags: null,
  height: null
}
const rows: ApiMember[] = [base, { ...base, id: 'm-2', memberCode: 'M000002', fullName: '李小華' }]

const totalCount = ref(2)
const memberRows = ref(rows)
const mockFetchMembers = vi.fn()
const mockUpdateMembersStatus = vi.fn()
const mockDeleteMember = vi.fn()
vi.stubGlobal('useMembers', () => ({
  members: memberRows,
  totalCount,
  isLoading: ref(false),
  fetchMembers: mockFetchMembers,
  updateMembersStatus: mockUpdateMembersStatus,
  deleteMember: mockDeleteMember
}))
vi.stubGlobal('useBranches', () => ({
  branches: ref([{ id: 'branch-1', name: '總店' }]),
  fetchBranches: vi.fn().mockResolvedValue(undefined)
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.stubGlobal('useToast', () => toast)
const mockConfirm = vi.fn()
vi.stubGlobal('useConfirm', () => ({ confirm: mockConfirm }))

const passthrough = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) })

async function mountPage() {
  const wrapper = mount(MembersIndex, {
    global: {
      mocks: {
        getMemberStatusBadge: (s: string) => ({ label: s, variant: 'default' }),
        formatDate: (d: string) => d
      },
      stubs: {
        PageContainer: passthrough,
        PageHeader: true,
        AppAvatar: true,
        AppModal: true,
        NuxtLink: passthrough
      }
    }
  })
  await flushPromises()
  return wrapper
}

async function selectBoth(w: VueWrapper) {
  for (const box of w.findAll('button.member-checkbox')) await box.trigger('click')
}

const batchButton = (w: VueWrapper, text: string) => w.findAll('.batch-bar button').find(b => b.text().includes(text))!

describe('members/index.vue batch actions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    actor.value = { role: 'manager' }
    totalCount.value = 2
    memberRows.value = rows
    mockFetchMembers.mockResolvedValue(undefined)
    mockConfirm.mockResolvedValue(true)
  })

  it('combines missing phone with the other filters, resets pagination and selection, and exports the same scope', async () => {
    totalCount.value = 100
    const page = await mountPage()
    const button = (name: string) => page.findAll('button').find(b => b.text() === name)!
    await page.get('select.filter-select').setValue('branch-1')
    await page.get('input[aria-label="搜尋會員"]').setValue('小明')
    await button('有效').trigger('click')
    await button('下一頁').trigger('click')
    expect(mockFetchMembers).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
    await selectBoth(page)
    expect(page.find('.batch-bar').exists()).toBe(true)
    const missing = button('缺電話')
    expect(missing.attributes('aria-pressed')).toBe('false')
    await missing.trigger('click')
    expect(page.find('.batch-bar').exists()).toBe(false)
    expect(missing.attributes('aria-pressed')).toBe('true')
    const filters = { search: '小明', branchId: 'branch-1', status: 'ACTIVE', missingPhone: '1' }
    expect(mockFetchMembers).toHaveBeenLastCalledWith(expect.objectContaining({ ...filters, page: 1 }))
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 503 }))
    try {
      await button('匯出全部篩選結果').trigger('click')
      const url = new URL(String(request.mock.calls[0]![0]), 'http://localhost')
      expect(url.pathname).toBe('/api/members/export')
      expect(Object.fromEntries(url.searchParams)).toEqual(filters)
    } finally {
      request.mockRestore()
    }
    await missing.trigger('click')
    expect(missing.attributes('aria-pressed')).toBe('false')
    expect(mockFetchMembers.mock.calls.at(-1)![0].missingPhone).toBeUndefined()
    page.unmount()
  })

  it('clears checked members when the branch changes on page one', async () => {
    const wrapper = await mountPage()
    await selectBoth(wrapper)
    expect(wrapper.find('.batch-bar').exists()).toBe(true)
    await wrapper.get('select.filter-select').setValue('branch-1')
    expect(wrapper.find('.batch-bar').exists()).toBe(false)
  })

  it('clears checked members when the missing-phone filter changes on page one', async () => {
    const wrapper = await mountPage()
    await selectBoth(wrapper)
    expect(wrapper.find('.batch-bar').exists()).toBe(true)
    await wrapper.findAll('button').find(b => b.text() === '缺電話')!.trigger('click')
    expect(wrapper.find('.batch-bar').exists()).toBe(false)
  })

  it('sets the status through the members API and toasts only the real number of updates', async () => {
    mockUpdateMembersStatus.mockResolvedValue({ updated: 1, failed: 1 })
    const wrapper = await mountPage()
    await selectBoth(wrapper)

    await batchButton(wrapper, '設為停權').trigger('click')
    await flushPromises()

    expect(mockUpdateMembersStatus).toHaveBeenCalledWith(['m-1', 'm-2'], 'SUSPENDED')
    expect(toast.success).toHaveBeenCalledWith('已將 1 位會員設為「停權」')
    expect(toast.error).toHaveBeenCalledWith('1 位會員狀態更新失敗')
    // the list is reloaded so it shows what the server now has
    expect(mockFetchMembers).toHaveBeenCalledTimes(2)
  })

  it('shows no success toast when every update failed', async () => {
    mockUpdateMembersStatus.mockResolvedValue({ updated: 0, failed: 2 })
    const wrapper = await mountPage()
    await selectBoth(wrapper)

    await batchButton(wrapper, '設為封鎖').trigger('click')
    await flushPromises()

    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('2 位會員狀態更新失敗')
  })

  it('offers no manual 設為有效 for members that are not suspended or banned (decision 66)', async () => {
    const wrapper = await mountPage()
    await selectBoth(wrapper)

    expect(batchButton(wrapper, '設為有效')).toBeUndefined()
  })

  it('offers 設為有效 when a suspended member is selected', async () => {
    memberRows.value = [{ ...base, status: 'SUSPENDED' }]
    mockUpdateMembersStatus.mockResolvedValue({ updated: 1, failed: 0 })
    const wrapper = await mountPage()
    await selectBoth(wrapper)

    await batchButton(wrapper, '設為有效').trigger('click')
    await flushPromises()

    expect(mockUpdateMembersStatus).toHaveBeenCalledWith(['m-1'], 'ACTIVE')
  })

  it('gives front-desk staff no status, archive or export actions', async () => {
    actor.value = { role: 'staff' }
    const wrapper = await mountPage()
    await selectBoth(wrapper)

    expect(wrapper.findAll('.batch-bar button').map(b => b.text())).toEqual(['取消選擇'])
    expect(wrapper.text()).not.toContain('匯出')
  })

  it('does nothing when the confirmation is cancelled', async () => {
    mockConfirm.mockResolvedValue(false)
    const wrapper = await mountPage()
    await selectBoth(wrapper)

    await batchButton(wrapper, '設為封鎖').trigger('click')
    await flushPromises()

    expect(mockUpdateMembersStatus).not.toHaveBeenCalled()
  })

  it('archives the selected members and counts only the ones the API accepted', async () => {
    mockDeleteMember.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const wrapper = await mountPage()
    await selectBoth(wrapper)

    await batchButton(wrapper, '封存').trigger('click')
    await flushPromises()

    expect(mockDeleteMember).toHaveBeenCalledWith('m-1', { showToast: false })
    expect(mockDeleteMember).toHaveBeenCalledWith('m-2', { showToast: false })
    expect(toast.success).toHaveBeenCalledWith('已封存 1 位會員')
    expect(toast.error).toHaveBeenCalledWith('1 位會員封存失敗')
  })
  it('shows the pressed batch button as pending and sends nothing twice', async () => {
    let answer!: (value: unknown) => void
    mockUpdateMembersStatus.mockReturnValue(new Promise(resolve => { answer = resolve }))
    const wrapper = await mountPage()
    await selectBoth(wrapper)
    await batchButton(wrapper, '設為停權').trigger('click')
    await flushPromises()
    expect(batchButton(wrapper, MESSAGES.ACTIONS.PROCESSING).attributes('disabled')).toBeDefined()
    expect(batchButton(wrapper, '封存').attributes('disabled')).toBeDefined()
    expect(wrapper.find('table').exists()).toBe(true)
    await batchButton(wrapper, MESSAGES.ACTIONS.PROCESSING).trigger('click')
    expect(mockUpdateMembersStatus).toHaveBeenCalledTimes(1)
    answer({ updated: 2, failed: 0 })
    await flushPromises()
    expect(wrapper.find('.batch-bar').exists()).toBe(false)
  })
})
