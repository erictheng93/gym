import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import Page from './index.vue'

const row = { operationId: 'first', at: '2026-12-10T02:00:00Z', actor: { type: 'staff', name: '小王' }, counts: [{ type: 'members', action: 'update', count: 1 }], subject: '陳大華', reverted: false }
const change = { id: 'c', resourceType: 'members', action: 'update', resourceId: 'm', oldValues: { phone: '0911' }, newValues: { phone: '0922' }, redacted: [] }
const detail = { operation: row, changes: [change], revert: { mode: 'generic', revertible: true, reason: null, effects: [], conflicts: [] } }
const fetcher = vi.fn()
beforeEach(() => {
  fetcher.mockReset().mockResolvedValueOnce({ data: [structuredClone(row)], nextCursor: 'next' })
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRuntimeConfig', () => ({public: {apiBaseUrl: '/backend'}}))
  vi.stubGlobal('$fetch', fetcher)
  vi.stubGlobal('useBranches', () => ({ branches: ref([{ id: 'b1', name: '台北店' }]), fetchBranches: vi.fn() }))
  vi.stubGlobal('useEmployees', () => ({ fetchAllEmployees: async () => [{ id: 'e1', fullName: '小王' }] }))
})
const modal = defineComponent({props:{modelValue:Boolean,title:String},template:'<section v-if="modelValue" role="dialog"><slot/><slot name="footer"/></section>'})
async function page() {
  const w = mount(Page, {global:{stubs:{AppModal: modal, PageHeader:true}}})
  await flushPromises()
  return w
}
it('filters and identifies historical contract reads without offering a revert', async () => {
  const type = 'legacy_contract_documents'
  const operation = { ...row, counts: [{ type, action: 'read', count: 1 }] }
  fetcher.mockReset().mockResolvedValueOnce({ data: [operation] }).mockResolvedValueOnce({
    operation, changes: [{ ...change, resourceType: type, resourceId: 'document-id', action: 'read', oldValues: null, newValues: null }],
    revert: { revertible: false, reason: '查核用', conflicts: [] }
  })
  const w = await page()
  expect(w.get('option[value=read]').text()).toBe('查閱')
  await w.get('.what button').trigger('click')
  await flushPromises()
  const dialog = w.get('[role=dialog]')
  for (const label of ['查閱歷史合約', row.subject, '文件編號：document-id']) expect(dialog.text()).toContain(label)
  expect(dialog.text()).not.toContain('還原此操作')
})

it('names an import batch and offers no revert', async () => {
  const type = 'legacy_records'
  const operation = { ...row, subject: null, counts: [{ type, action: 'import', count: 1 }] }
  fetcher.mockReset().mockResolvedValueOnce({ data: [operation] }).mockResolvedValueOnce({
    operation, changes: [{ ...change, resourceType: type, resourceId: null, action: 'import', oldValues: null, newValues: null }],
    revert: { revertible: false, reason: '整批匯入無法從操作紀錄還原', conflicts: [] }
  })
  const w = await page()
  expect(w.get('option[value=import]').text()).toBe('匯入')
  await w.get('.what button').trigger('click')
  await flushPromises()
  const dialog = w.get('[role=dialog]')
  for (const label of ['匯入舊系統資料', '整批匯入無法從操作紀錄還原']) expect(dialog.text()).toContain(label)
  expect(dialog.text()).not.toContain('還原此操作')
  expect(dialog.text()).not.toContain('文件編號')
})

it('pages, previews the inverse, preserves conflicts and marks the successful operation', async () => {
  const w = await page()
  const button = (label: string) => w.findAll('button').find(b=>b.text().includes(label))!
  fetcher.mockResolvedValueOnce({data:[{...row, operationId:'second',counts:[{type:'leads',action:'create',count:2}]}],nextCursor:null})
  await button('載入更多').trigger('click'); await flushPromises()
  expect(w.text()).toContain('新增名單 ×2')
  expect(fetcher.mock.calls[1]![1].query.cursor).toBe('next')
  fetcher.mockResolvedValueOnce(structuredClone(detail))
  await button(row.subject).trigger('click'); await flushPromises()
  await button('還原此操作').trigger('click')
  const preview = w.findAll('[role=dialog]').at(-1)!
  expect(preview.text()).toContain('還原會直接寫回原本的值，不會重新檢查業務規則。')
  expect(preview.text()).toMatch(/0922.*0911/s)
  expect(button('確認還原').attributes('disabled')).toBeDefined()
  expect(w.get('textarea').attributes('maxlength')).toBe('500')
  await w.get('textarea').setValue('字'.repeat(501))
  expect(button('確認還原').attributes('disabled')).toBeDefined()
  await w.get('textarea').setValue('字'.repeat(500))
  expect(button('確認還原').attributes('disabled')).toBeUndefined()
  await w.get('textarea').setValue('訂正電話')
  fetcher.mockRejectedValueOnce({data:{error:'資料衝突',conflicts:[{resourceType:'members',resourceId:'m',fields:['phone','mystery_field']}]}})
  await button('確認還原').trigger('click'); await flushPromises()
  expect(preview.text()).toContain('資料衝突')
  expect(preview.get('[role=alert]').text()).toContain('電話')
  expect(preview.get('[role=alert]').text()).toContain('mystery_field')
  expect(preview.get('[role=alert]').text()).not.toContain('undefined')
  expect(w.get('.records tbody tr').text()).not.toContain('已還原')
  fetcher.mockResolvedValueOnce({operationId:'inverse'})
  await button('確認還原').trigger('click'); await flushPromises()
  expect(fetcher.mock.lastCall?.[1]).toMatchObject({method:'POST',body:{reason:'訂正電話'}})
  expect(w.get('.records tbody tr').text()).toContain('已還原')
})
it('hides encrypted coach notes in the change and revert preview', async () => {
  const w = await page()
  const oldValues = { content: 'v1.' + 'a'.repeat(39) }
  const newValues = { content: 'v1.' + 'b'.repeat(42) }
  fetcher.mockResolvedValueOnce({ ...detail, changes: [{ ...change, resourceType: 'coach_notes', oldValues, newValues }] })
  const click = (label: string) => w.findAll('button').find(b => b.text().includes(label))!.trigger('click')
  await click(row.subject)
  await flushPromises()
  await click('還原此操作')
  const dialogs = w.findAll('[role=dialog]')
  expect(dialogs).toHaveLength(2)
  for (const dialog of dialogs) expect(dialog.text()).toMatch(/已加密.*已加密/s)
  expect(w.text()).not.toContain('v1.')
})

it('shows class changes and the reason in place of a revert button', async () => {
  const w = await page()
  const reason = '課堂請從編輯畫面修改，以便檢查預約與名額'
  fetcher.mockResolvedValueOnce({...detail,revert:{mode:null,revertible:false,reason,effects:[],conflicts:[{resourceType:'bookings',resourceId:null,fields:[]},{resourceType:'members',resourceId:'m',fields:['phone']}]}})
  await w.findAll('button').find(b=>b.text().includes(row.subject))!.trigger('click'); await flushPromises()
  expect(w.text()).toContain(reason)
  expect(w.get('.refusal ul').text()).toMatch(/預約.*會員：電話/s)
  expect(w.text()).toContain('0922')
  expect(w.text()).not.toContain('還原此操作')
})

it.each([
  ['flow', 'contracts', 'update', { status: 'CANCELLED' }, ['合約恢復為啟用中', '1 筆預約不會自動恢復']],
  ['generic', 'leads', 'delete', null, ['重新建立', '0911', '還原後的值']],
  ['generic', 'leads', 'create', { phone: '0922' }, ['刪除', '0922', '目前的值']]
] as const)('previews a %s revert of %s %s before sending', async (mode, resourceType, action, newValues, expected) => {
  const w = await page()
  const effects = mode === 'flow' ? [...expected] : []
  fetcher.mockResolvedValueOnce({...detail, changes:[{...change,resourceType,action,newValues}], revert:{mode,revertible:true,reason:null,effects,conflicts:[]}})
  const click = (label: string) => w.findAll('button').find(b => b.text().includes(label))!.trigger('click')
  await click(row.subject); await flushPromises()
  await click('還原此操作')
  const preview = w.findAll('[role=dialog]').at(-1)!.text()
  for (const label of expected) expect(preview).toContain(label)
  expect(preview.includes('不會重新檢查業務規則')).toBe(mode === 'generic')
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('starts a new query without the old cursor when filters are applied', async () => {
  const w = await page()
  const selects = w.findAll('select')
  await selects[0]!.setValue('e1')
  await selects[1]!.setValue('coach')
  fetcher.mockResolvedValueOnce({data:[],nextCursor:null})
  await w.get('form').trigger('submit'); await flushPromises()
  const query = fetcher.mock.lastCall?.[1].query
  expect(query).toMatchObject({actorType:'coach',employeeId:'e1',from:expect.any(String),to:expect.any(String)})
  expect(query).not.toHaveProperty('cursor')
  expect(w.text()).toContain('沒有符合條件的操作紀錄')
})

it('previews successive changes to the same field in undo order', async () => {
  const w = await page()
  fetcher.mockResolvedValueOnce({...detail,changes:[change,{...change,id:'later',oldValues:{phone:'0922'},newValues:{phone:'0933'}}]})
  await w.findAll('button').find(b=>b.text().includes(row.subject))!.trigger('click'); await flushPromises()
  await w.findAll('button').find(b=>b.text().includes('還原此操作'))!.trigger('click')
  expect(w.findAll('[role=dialog]').at(-1)!.text()).toMatch(/0933.*0922.*0922.*0911/s)
})

it('filters by the selected actor and resource without copying identifiers', async () => {
  const selected = { ...row, actor: { ...row.actor, id: 'staff-id' } }
  const result = { data: [selected], nextCursor: 'older' }
  fetcher.mockReset().mockResolvedValueOnce(result)
  const w = await page()
  fetcher.mockResolvedValueOnce(result)
  await w.get('button[aria-label^="篩選操作人"]').trigger('click')
  await flushPromises()
  expect(fetcher.mock.lastCall?.[1].query).toMatchObject({ userId: 'staff-id' })
  expect(w.find('[role=dialog]').exists()).toBe(false)
  fetcher.mockResolvedValueOnce(structuredClone(detail))
  await w.findAll('button').find(b => b.text().includes(row.subject))!.trigger('click')
  await flushPromises()
  fetcher.mockResolvedValueOnce({ data: [], nextCursor: null })
  await w.findAll('button').find(b => b.text().includes('查看此筆資料的所有紀錄'))!.trigger('click')
  await flushPromises()
  expect(fetcher.mock.lastCall?.[1].query).toMatchObject({ resourceType: 'members', resourceId: 'm' })
  expect(fetcher.mock.lastCall?.[1].query).not.toHaveProperty('userId')
  expect(fetcher.mock.lastCall?.[1].query).not.toHaveProperty('cursor')
  expect(w.find('[role=dialog]').exists()).toBe(false)
  const chip = w.findAll('button').find(b => b.text().includes('資料：會員 陳大華'))!
  fetcher.mockResolvedValueOnce({ data: [], nextCursor: null })
  await chip.trigger('click')
  await flushPromises()
  expect(fetcher.mock.lastCall?.[1].query).not.toHaveProperty('resourceId')
})

it('shows why an operation was reverted and moves between the two records', async () => {
  const w = await page()
  const undo = { ...row, operationId: 'undo', revertsOperationId: 'first', reason: '訂正電話' }
  const branchChange = { ...change, oldValues: { branch_id: 'b1' }, newValues: { branch_id: 'gone' } }
  fetcher.mockResolvedValueOnce({ operation: { ...row, reverted: true, revertedBy: 'undo' }, changes: [branchChange], revert: { mode: null, revertible: false, reason: '這次操作已被還原', effects: [], conflicts: [] } })
  await w.findAll('button').find(b => b.text().includes(row.subject))!.trigger('click'); await flushPromises()
  expect(w.get('[role=dialog]').text()).toMatch(/台北店.*gone/s)
  fetcher.mockResolvedValueOnce({ operation: undo, changes: [change], revert: { mode: null, revertible: false, reason: '還原操作無法再次還原', effects: [], conflicts: [] } })
  await w.findAll('button').find(b => b.text() === '查看還原紀錄')!.trigger('click'); await flushPromises()
  expect(fetcher.mock.lastCall?.[0]).toBe('/operations/undo')
  expect(w.get('[role=dialog]').text()).toContain('還原原因：訂正電話')
  expect(w.findAll('button').some(b => b.text() === '查看被還原的操作')).toBe(true)
})
