import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { computed, watch, onMounted } from 'vue'
import FormField from '../../../../../../packages/ui/components/form/FormField.vue'
import FormSelect from '../../../../../../packages/ui/components/form/FormSelect.vue'
import MemberEdit from './edit.vue'

vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('onMounted', onMounted)
vi.stubGlobal('definePageMeta', vi.fn())
const memberId = 'a1b2c3d4-0000-4000-8000-000000000001'
const main = 'b0000000-0000-4000-8000-000000000001'
const other = 'b0000000-0000-4000-8000-000000000002'
const push = vi.fn()
const user = ref({ role: 'admin' })
const api = {
  getMember: vi.fn().mockResolvedValue({ fullName: '測試會員', status: 'ACTIVE', branchId: main, phone: '0912345678' }),
  updateMember: vi.fn().mockResolvedValue({}),
  getMemberBranches: vi.fn(),
  updateMemberBranches: vi.fn()
}
vi.stubGlobal('useRoute', () => ({ params: { memberId } }))
vi.stubGlobal('useRouter', () => ({ push }))
vi.stubGlobal('useAuth', () => ({ user }))
vi.stubGlobal('useMembers', () => api)
vi.stubGlobal('useBranches', () => ({
  branches: ref([{ id: main, name: '甲店' }, { id: other, name: '乙店' }]), fetchBranches: vi.fn()
}))

async function mountPage() {
  const page = mount(MemberEdit, { global: { components: { FormField, FormSelect }, stubs: { FormInput: true } } })
  await flushPromises()
  return page
}
async function submit(page: VueWrapper) {
  await page.get('form').trigger('submit')
  await flushPromises()
}

describe('member branch editing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    user.value.role = 'admin'
    api.getMemberBranches.mockResolvedValue({ branches: [] })
    api.updateMemberBranches.mockResolvedValue({ branches: [] })
  })

  it('saves a new selection after PATCH', async () => {
    const page = await mountPage()
    expect(page.text()).not.toContain('可授課')
    await page.get('input[type="checkbox"]').setValue(true)
    await submit(page)
    expect(api.updateMember).toHaveBeenCalledBefore(api.updateMemberBranches)
    expect(api.updateMemberBranches).toHaveBeenCalledWith(memberId, [other])
    expect(push).toHaveBeenCalledWith('/members/' + memberId)
  })

  it('skips unchanged memberships', async () => {
    await submit(await mountPage())
    expect(api.updateMember).toHaveBeenCalled()
    expect(api.updateMemberBranches).not.toHaveBeenCalled()
  })

  it('excludes the new main branch', async () => {
    api.getMemberBranches.mockResolvedValue({ branches: [{ branchId: other }] })
    const page = await mountPage()
    const select = page.findAll('select').find(s => s.text().includes('乙店'))!
    await select.setValue(other)
    await submit(page)
    expect(api.updateMemberBranches).toHaveBeenCalledWith(memberId, [])
  })

  it.each(['manager', 'failed read'])('preserves existing memberships for %s', async (scenario) => {
    if (scenario === 'manager') user.value.role = 'manager'
    else api.getMemberBranches.mockResolvedValue(null)
    const page = await mountPage()
    expect(page.find('input[type="checkbox"]').exists()).toBe(false)
    await submit(page)
    expect(api.updateMember).toHaveBeenCalled()
    expect(api.updateMemberBranches).not.toHaveBeenCalled()
  })

  it('stays on partial failure and skips PUT on PATCH failure', async () => {
    api.updateMember.mockResolvedValueOnce(null)
    api.updateMemberBranches.mockResolvedValue(null)
    const page = await mountPage()
    await page.get('input[type="checkbox"]').setValue(true)
    await submit(page)
    expect(api.updateMemberBranches).not.toHaveBeenCalled()
    await submit(page)
    expect(page.text()).toContain('基本資料已儲存，但其他分店未更新，請再試一次')
    expect(push).not.toHaveBeenCalled()
  })
})
