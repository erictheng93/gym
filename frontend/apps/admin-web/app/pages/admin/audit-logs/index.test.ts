import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import Page from './index.vue'

const row = { operationId: 'first', at: '2026-12-10T02:00:00Z', actor: { type: 'staff', name: '小王' }, summary: '修改 會員', reverted: false }
const change = { id: 'c', resourceType: 'members', action: 'update', resourceId: 'm', oldValues: { phone: '0911' }, newValues: { phone: '0922' }, redacted: [] }
const detail = { operation: row, changes: [change], revert: { mode: 'generic', revertible: true, reason: null } }
const fetcher = vi.fn()
beforeEach(() => {
  fetcher.mockReset().mockResolvedValueOnce({ data: [structuredClone(row)], nextCursor: 'next' })
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRuntimeConfig', () => ({public: {apiBaseUrl: '/backend'}}))
  vi.stubGlobal('$fetch', fetcher)
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
})
const modal = defineComponent({props:{modelValue:Boolean,title:String},template:'<section v-if="modelValue" role="dialog"><slot/><slot name="footer"/></section>'})
async function page() {
  const w = mount(Page, {global:{stubs:{AppModal: modal, PageContainer:{template:'<main><slot/></main>'}, PageHeader:true}}})
  await flushPromises()
  return w
}
it('pages, previews the inverse, preserves conflicts and marks the successful operation', async () => {
  const w = await page()
  const button = (label: string) => w.findAll('button').find(b=>b.text().includes(label))!
  fetcher.mockResolvedValueOnce({data:[{...row, operationId:'second',summary:'新增 名單'}],nextCursor:null})
  await button('載入更多').trigger('click'); await flushPromises()
  expect(w.text()).toContain('新增 名單')
  expect(fetcher.mock.calls[1]![1].query.cursor).toBe('next')
  fetcher.mockResolvedValueOnce(structuredClone(detail))
  await button(row.summary).trigger('click'); await flushPromises()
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
it('shows class changes and the reason in place of a revert button', async () => {
  const w = await page()
  const reason = '課堂請從編輯畫面修改，以便檢查預約與名額'
  fetcher.mockResolvedValueOnce({...detail,revert:{mode:null,revertible:false,reason}})
  await w.findAll('button').find(b=>b.text().includes(row.summary))!.trigger('click'); await flushPromises()
  expect(w.text()).toContain(reason)
  expect(w.text()).toContain('0922')
  expect(w.text()).not.toContain('還原此操作')
})

it.each([
  ['void_payment', 'payments', 'create', { amount: '1250.00', payment_date: '2026-12-09' }, ['1250.00', '2026-12-09', '合約將回到未付／部分付款']],
  ['resume_contract', 'contracts', 'update', {status: 'PAUSED'}, ['暫停中 → 啟用', '不是撤銷暫停', '確認提前恢復']],
  ['generic', 'leads', 'delete', null, ['重新建立', '0911']]
] as const)('previews %s for %s before sending', async (mode, resourceType, action, newValues, expected) => {
  const w = await page()
  fetcher.mockResolvedValueOnce({...detail, changes:[{...change,resourceType,action,newValues}], revert:{mode,revertible:true,reason:null}})
  const click = (label: string) => w.findAll('button').find(b => b.text().includes(label))!.trigger('click')
  await click(row.summary); await flushPromises()
  await click(mode === 'resume_contract' ? '提前恢復合約' : '還原此操作')
  const preview = w.findAll('[role=dialog]').at(-1)!.text()
  for (const label of expected) expect(preview).toContain(label)
  expect(preview.includes('不會重新檢查業務規則')).toBe(mode === 'generic')
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('starts a new query without the old cursor when filters are applied', async () => {
  const w = await page()
  await w.get('select').setValue('coach')
  fetcher.mockResolvedValueOnce({data:[],nextCursor:null})
  await w.get('form').trigger('submit'); await flushPromises()
  const query = fetcher.mock.lastCall?.[1].query
  expect(query).toMatchObject({actorType:'coach',from:expect.any(String),to:expect.any(String)})
  expect(query).not.toHaveProperty('cursor')
  expect(w.text()).toContain('沒有符合條件的操作紀錄')
})

it('previews successive changes to the same field in undo order', async () => {
  const w = await page()
  fetcher.mockResolvedValueOnce({...detail,changes:[change,{...change,id:'later',oldValues:{phone:'0922'},newValues:{phone:'0933'}}]})
  await w.findAll('button').find(b=>b.text().includes(row.summary))!.trigger('click'); await flushPromises()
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
  expect(fetcher.mock.lastCall?.[1].query).toMatchObject({ userId: 'staff-id', actorType: 'staff' })
  expect(w.find('[role=dialog]').exists()).toBe(false)
  fetcher.mockResolvedValueOnce(structuredClone(detail))
  await w.findAll('button').find(b => b.text() === row.summary)!.trigger('click')
  await flushPromises()
  fetcher.mockResolvedValueOnce({ data: [], nextCursor: null })
  await w.findAll('button').find(b => b.text().includes('篩選此筆資料'))!.trigger('click')
  await flushPromises()
  expect(fetcher.mock.lastCall?.[1].query).toMatchObject({ resourceType: 'members', resourceId: 'm', userId: 'staff-id' })
  expect(fetcher.mock.lastCall?.[1].query).not.toHaveProperty('cursor')
  expect(w.find('[role=dialog]').exists()).toBe(false)
})
