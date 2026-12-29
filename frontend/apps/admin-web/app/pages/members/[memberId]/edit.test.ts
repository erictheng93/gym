import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { computed, watch, onMounted } from 'vue'
import FormField from '../../../../../../packages/ui/components/form/FormField.vue'
import FormSelect from '../../../../../../packages/ui/components/form/FormSelect.vue'
import FormInput from '../../../../../../packages/ui/components/form/FormInput.vue'
import FormTextarea from '../../../../../../packages/ui/components/form/FormTextarea.vue'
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
  const page = mount(MemberEdit, { global: { components: { FormField, FormSelect, FormInput, FormTextarea } } })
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

  const member = { fullName: '測試會員', status: 'ACTIVE', branchId: main, phone: '', address: '測試路 3 號', notes: '第一行\n第二行' }
  const idInput = 'input[aria-label="身分證號"]'

  it.each(['manager', 'staff'])('preserves all private fields when %s edits only the name', async role => {
    user.value.role = role
    api.getMember.mockResolvedValueOnce({ ...member, idNumber: role === 'manager' ? 'A123456789' : '****6789' })
    const page = await mountPage()
    expect((page.get(idInput).element as HTMLInputElement).value).toBe(role === 'manager' ? 'A123456789' : '')
    if (role === 'staff') expect(page.text()).toContain('目前為 ****6789，留空表示不變更')
    await page.get('input[placeholder="請輸入會員姓名"]').setValue('測試更名')
    await submit(page)
    const patch = api.updateMember.mock.calls[0]![1]
    expect(patch.fullName).toBe('測試更名')
    expect(patch).not.toHaveProperty('address')
    expect(patch).not.toHaveProperty('notes')
    expect(patch).not.toHaveProperty('idNumber')
  })

  it.each([' - ', '+./'])('allows renaming without resubmitting legacy phone %s or long text', async phone => {
    api.getMember.mockResolvedValueOnce({ ...member, phone, address: '路'.repeat(500), notes: '註'.repeat(2001) })
    const page = await mountPage()
    await page.get('input[placeholder="請輸入會員姓名"]').setValue('只修改姓名')
    await submit(page)
    expect(api.updateMember).toHaveBeenCalledOnce()
    const patch = api.updateMember.mock.calls[0]![1]
    expect(patch.fullName).toBe('只修改姓名')
    for (const key of ['phone', 'address', 'notes']) expect(patch).not.toHaveProperty(key)
  })

  it('validates changed fields and sends explicit corrections and clears', async () => {
    api.getMember.mockResolvedValueOnce({ ...member, phone: ' - ' })
    const page = await mountPage()
    const address = page.get('input[aria-label="地址"]')
    await address.setValue('路'.repeat(201))
    await submit(page)
    expect(api.updateMember).not.toHaveBeenCalled()
    await address.setValue('新地址')
    await page.get('textarea').setValue('')
    await page.get('input[placeholder="0912-345-678"]').setValue('0912-345-678')
    await submit(page)
    expect(api.updateMember.mock.calls[0]![1]).toMatchObject({ address: '新地址', notes: null, phone: '0912345678' })
  })

  it('lets the front desk replace a masked number after correcting invalid input', async () => {
    user.value.role = 'staff'
    api.getMember.mockResolvedValueOnce({ ...member, idNumber: '****6789' })
    const page = await mountPage()
    for (const invalid of ['A 123', '****6789']) {
      await page.get(idInput).setValue(invalid)
      await submit(page)
      expect(api.updateMember).not.toHaveBeenCalled()
      expect(page.text()).toContain('身分證號只能包含英文字母和數字')
    }
    await page.get(idInput).setValue('A123456789')
    await submit(page)
    expect(api.updateMember.mock.calls[0]![1].idNumber).toBe('A123456789')
  })

  it('hides the form after a failed load and retries without inventing a masked number', async () => {
    api.getMember.mockResolvedValueOnce(null)
    const page = await mountPage()
    expect(page.find('form').exists()).toBe(false)
    expect(page.text()).toContain('無法載入會員資料')
    await page.findAll('button').find(b => b.text() === '重試')!.trigger('click')
    await flushPromises()
    expect(page.find('form').exists()).toBe(true)
    expect(page.text()).not.toContain('目前為')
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
