import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { computed, watch, onMounted } from 'vue'
import MemberDetailPage from './index.vue'
import FormField from '../../../../../../packages/ui/components/form/FormField.vue'
import FormSelect from '../../../../../../packages/ui/components/form/FormSelect.vue'

// vitest.setup.ts replaces computed/watch/onMounted with inert fakes for composable tests;
// a page test needs Vue's real reactivity.
vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onMounted', onMounted)

const MEMBER_ID = 'a1b2c3d4-0000-4000-8000-000000000001'
const COACH_A = 'c0000000-0000-4000-8000-00000000000a'
const COACH_B = 'c0000000-0000-4000-8000-00000000000b'

vi.stubGlobal('useRoute', () => ({ params: { memberId: MEMBER_ID } }))
vi.stubGlobal('useRouter', () => ({ push: vi.fn(), back: vi.fn() }))
vi.stubGlobal('definePageMeta', vi.fn())
vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'staff' }) }))

const membersApi = {
  getMember: vi.fn(),
  getMemberBranches: vi.fn().mockResolvedValue({ branches: [] }),
  deleteMember: vi.fn(),
  fetchMemberCoaches: vi.fn(),
  fetchMemberInstructors: vi.fn(),
  assignCoach: vi.fn(),
  unassignCoach: vi.fn()
}
vi.stubGlobal('useMembers', () => membersApi)
vi.stubGlobal('useContracts', () => ({ fetchContracts: vi.fn(), contracts: ref([]) }))
vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
const mockFetchAllEmployees = vi.fn()
vi.stubGlobal('useEmployees', () => ({ fetchAllEmployees: mockFetchAllEmployees }))

const assignment = { id: 'as-1', coachId: COACH_A, coachName: '林教練', role: 'PRIMARY', assignedAt: '2026-12-01T02:00:00Z' }

async function mountPage() {
  const wrapper = mount(MemberDetailPage, { global: { components: { FormField, FormSelect }, stubs: { NuxtLink: true, Teleport: true } } })
  await flushPromises()
  return wrapper
}

describe('members/[memberId]/index.vue coach card', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    membersApi.getMember.mockResolvedValue({ id: MEMBER_ID, fullName: '王小明', memberCode: 'M001', status: 'ACTIVE', branchId: null, tags: [] })
    membersApi.fetchMemberCoaches.mockResolvedValue([assignment])
    membersApi.assignCoach.mockResolvedValue(true)
    membersApi.unassignCoach.mockResolvedValue(true)
    membersApi.fetchMemberInstructors.mockResolvedValue([{ id: COACH_A, fullName: '林教練' }, { id: COACH_B, fullName: '陳教練' }])
  })

  it.each(['****6789', 'A123456789'])('displays the ID as supplied, address and multiline notes (%s)', async idNumber => {
    membersApi.getMember.mockResolvedValueOnce({ id: MEMBER_ID, fullName: '測試會員', status: 'ACTIVE',
      idNumber, address: '測試路 3 號', notes: '第一行\n第二行' })
    const page = await mountPage()
    expect(page.text()).toContain(idNumber)
    expect(page.text()).toContain('測試路 3 號')
    expect(page.get('.member-notes').text()).toContain('第一行\n第二行')
  })

  it('omits the notes section when empty', async () => {
    expect((await mountPage()).find('.member-notes').exists()).toBe(false)
  })

  it('shows memberships to staff who can view the member', async () => {
    membersApi.getMemberBranches.mockResolvedValueOnce({ mainBranch: { name: '甲店' }, branches: [{ name: '乙店' }] })
    const page = await mountPage()
    expect(membersApi.getMemberBranches).toHaveBeenCalledWith(MEMBER_ID)
    expect(page.text()).toContain('主店甲店')
    expect(page.text()).toContain('其他分店乙店')
    expect((await mountPage()).text()).not.toContain('其他分店')
  })

  it('lists the active coaches with their role', async () => {
    const card = (await mountPage()).find('[data-test="member-coaches"]')
    expect(membersApi.fetchMemberCoaches).toHaveBeenCalledWith(MEMBER_ID)
    expect(card.text()).toContain('林教練')
    expect(card.text()).toContain('主要教練')
  })

  it('assigns a coach who is not yet assigned, then reloads the list', async () => {
    const wrapper = await mountPage()
    expect(membersApi.fetchMemberInstructors).toHaveBeenCalledWith(MEMBER_ID)
    expect(mockFetchAllEmployees).not.toHaveBeenCalled()
    const card = wrapper.find('[data-test="member-coaches"]')
    const [coachSelect, roleSelect] = card.findAll('select')
    expect(coachSelect!.findAll('option').map(o => o.text())).not.toContain('林教練')
    await coachSelect!.setValue(COACH_B)
    await roleSelect!.setValue('SECONDARY')
    await card.find('form').trigger('submit')
    await flushPromises()
    expect(membersApi.assignCoach).toHaveBeenCalledWith(MEMBER_ID, { coachId: COACH_B, role: 'SECONDARY' })
    expect(membersApi.fetchMemberCoaches).toHaveBeenCalledTimes(2)
  })

  it('unassigns a coach, then reloads the list', async () => {
    const card = (await mountPage()).find('[data-test="member-coaches"]')
    await card.find('button[aria-label="解除指派 林教練"]').trigger('click')
    await flushPromises()
    expect(membersApi.unassignCoach).toHaveBeenCalledWith(MEMBER_ID, 'as-1')
    expect(membersApi.fetchMemberCoaches).toHaveBeenCalledTimes(2)
  })
})
