import { mount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { expect, it, vi } from 'vitest'
import Page from './index.vue'

const row = { id: 'i1', type: 'EQUIPMENT', title: '跑步機故障', status: 'SUBMITTED', createdAt: '2030-01-01T02:00:00Z',
  member: { id: 'm1', fullName: '陳會員', memberCode: 'M001' }, branch: { id: 'b1', name: '本店' }, assignedTo: null }
const detail = { ...row, content: '螢幕沒有反應', statusHistory: [
  { id: 'h1', fromStatus: null, toStatus: 'SUBMITTED', note: '問題已提交', createdAt: '2030-01-01T02:00:00Z', handler: null },
] }

function setup() {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  vi.stubGlobal('useEmployees', () => ({ fetchAllEmployees: vi.fn().mockResolvedValue([
    { id: 'e1', fullName: '王店長', branchId: 'b1', jobTitleId: 't1' }, { id: 'e2', fullName: '他店員工', branchId: 'b2', jobTitleId: 't1' },
    { id: 'e3', fullName: '本店教練', branchId: 'b1', jobTitleId: 't2' },
  ]) }))
  vi.stubGlobal('useJobTitles', () => ({ jobTitles: ref([{ id: 't1', code: 'MANAGER' }, { id: 't2', code: 'COACH' }]), fetchJobTitles: vi.fn() }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  const api = {
    list: vi.fn().mockResolvedValue({ data: [row], pagination: { totalPages: 1 } }),
    get: vi.fn().mockResolvedValue({ data: detail }),
    update: vi.fn().mockResolvedValue({ data: {} }),
  }
  vi.stubGlobal('useIssueReports', () => api)
  return api
}

it('lists reports and offers only the three back-office statuses', async () => {
  const api = setup()
  const page = mount(Page)
  await flushPromises()
  expect(page.text()).toContain('陳會員')
  expect(page.text()).toContain('M001')
  const statusFilter = page.find('select[aria-label="狀態篩選"]')
  expect(statusFilter.findAll('option').map(o => o.text())).toEqual(['全部狀態', '已提交', '處理中', '已解決'])
  await statusFilter.setValue('IN_PROGRESS')
  await flushPromises()
  expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'IN_PROGRESS', page: 1 }))
  page.unmount()
})

it('opens the detail panel and sends the changed status, assignee and reply', async () => {
  const api = setup()
  const page = mount(Page, { attachTo: document.body })
  await flushPromises()
  await page.find('button.row-open').trigger('click')
  await flushPromises()
  expect(api.get).toHaveBeenCalledWith('i1')
  const panel = page.find('[role="dialog"]')
  expect(panel.text()).toContain('問題已提交')
  expect(panel.find('select[aria-label="處理狀態"]').findAll('option').map(o => o.text())).toEqual(['已提交', '處理中', '已解決'])
  const assignee = panel.find('select[aria-label="負責人"]')
  expect(assignee.findAll('option').map(o => o.text())).toEqual(['未指派', '王店長'])
  await panel.find('select[aria-label="處理狀態"]').setValue('IN_PROGRESS')
  await assignee.setValue('e1')
  await panel.find('textarea').setValue('  已請廠商維修  ')
  await panel.find('form').trigger('submit')
  await flushPromises()
  expect(api.update).toHaveBeenCalledWith('i1', { status: 'IN_PROGRESS', assignedTo: 'e1', reply: '已請廠商維修' })
  expect(api.get).toHaveBeenCalledTimes(2)
  page.unmount()
})

it('does not send untouched fields', async () => {
  const api = setup()
  const page = mount(Page, { attachTo: document.body })
  await flushPromises()
  await page.find('button.row-open').trigger('click')
  await flushPromises()
  await page.find('[role="dialog"] textarea').setValue('收到')
  await page.find('[role="dialog"] form').trigger('submit')
  await flushPromises()
  expect(api.update).toHaveBeenCalledWith('i1', { reply: '收到' })
  page.unmount()
})

it('offers only the statuses the current one can move to', async () => {
  const api = setup()
  api.get.mockResolvedValue({ data: { ...detail, status: 'IN_PROGRESS' } })
  const page = mount(Page, { attachTo: document.body })
  await flushPromises()
  await page.find('button.row-open').trigger('click')
  await flushPromises()
  expect(page.find('select[aria-label="處理狀態"]').findAll('option').map(o => o.text())).toEqual(['處理中', '已解決'])
  page.unmount()
})

it('clears the reply once sent and does not reopen a closed panel', async () => {
  const api = setup()
  let finish!: (value: unknown) => void
  api.update.mockReturnValue(new Promise(resolve => { finish = resolve }))
  const page = mount(Page, { attachTo: document.body })
  await flushPromises()
  await page.find('button.row-open').trigger('click')
  await flushPromises()
  await page.find('[role="dialog"] textarea').setValue('收到')
  await page.find('[role="dialog"] form').trigger('submit')
  await page.find('[role="dialog"] form').trigger('submit')
  expect(api.update).toHaveBeenCalledTimes(1)
  await page.find('button[aria-label="關閉"]').trigger('click')
  api.list.mockReturnValue(new Promise(() => {}))
  finish({ data: {} })
  await flushPromises()
  expect(page.find('[role="dialog"]').exists()).toBe(false)
  expect(page.find('table').exists()).toBe(true)
  page.unmount()
})

it('empties the reply before the reload answers', async () => {
  const api = setup()
  const page = mount(Page, { attachTo: document.body })
  await flushPromises()
  await page.find('button.row-open').trigger('click')
  await flushPromises()
  api.get.mockReturnValue(new Promise(() => {}))
  await page.find('[role="dialog"] textarea').setValue('收到')
  await page.find('[role="dialog"] form').trigger('submit')
  await flushPromises()
  expect((page.find('[role="dialog"] textarea').element as HTMLTextAreaElement).value).toBe('')
  page.unmount()
})
