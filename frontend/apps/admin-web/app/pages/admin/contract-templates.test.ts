import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import Page from './contract-templates.vue'

vi.unmock('~/composables/core/useFetch')

const current = { name: '教練課範本', body: '學員：。', planType: 'COUNT_BASED', version: 2, isActive: true }
const older = { ...current, name: '舊範本', body: '舊條款', version: 1, isActive: false }
const request = vi.fn()
const confirm = vi.fn()
const guard = vi.fn()
const reply = (data: unknown) => request.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, data }) })
const sent = () => JSON.parse(request.mock.lastCall![1].body)

enableAutoUnmount(afterEach)
beforeEach(() => {
  request.mockReset()
  confirm.mockReset().mockResolvedValue(true)
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('onBeforeRouteLeave', guard)
  vi.stubGlobal('tryUseNuxtApp', () => undefined)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '/backend' } }))
  vi.stubGlobal('useConfirm', () => ({ confirm }))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function page(role = 'admin', templates = [current, older]) {
  vi.stubGlobal('useAuth', () => ({ user: ref({ role }) }))
  reply({ templates, fields: ['會員姓名', '測試欄位'] })
  const w = mount(Page, { global: { stubs: { PageHeader: true } } })
  await flushPromises()
  expect(definePageMeta).toHaveBeenCalledWith(expect.objectContaining({ middleware: 'auth' }))
  expect(request).toHaveBeenCalledWith('/backend/api/contract-templates', expect.objectContaining({ method: 'GET' }))
  const click = async (label: string) => {
    await w.findAll('button').find(b => b.text() === label)!.trigger('click')
    await flushPromises()
  }
  return { w, click, leave: guard.mock.lastCall![0] }
}

it('explains that the end date of a class pack only limits refunds', async () => {
  const { w } = await page()
  expect(w.text()).toContain('計次套票的「到期日」是可退費的最後一天，之後仍可上完剩餘堂數')
})

it('confirms publication against the current version and uses the newly published version next time', async () => {
  const { w, click, leave } = await page()
  await w.get('textarea').setValue('新條款')
  confirm.mockResolvedValueOnce(false)
  await click('發布新版本')
  expect(request).toHaveBeenCalledTimes(1)
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: '新合約會使用這個版本。已建立的草稿仍用原本的條款。' }))
  reply({ ...current, body: '新條款', version: 3 })
  await click('發布新版本')
  expect(request).toHaveBeenLastCalledWith('/backend/api/contract-templates', expect.objectContaining({ method: 'POST' }))
  expect(sent()).toEqual({ name: current.name, body: '新條款', planType: 'COUNT_BASED', baseVersion: 2 })
  confirm.mockClear()
  expect(await leave()).toBe(true)
  expect(confirm).not.toHaveBeenCalled()
  await click('載入到編輯區')
  expect(w.get('textarea').element.value).toBe(current.body)
  reply({ ...current, version: 4 })
  await click('發布新版本')
  expect(sent().baseVersion).toBe(3)
})

it('warns about missing terms and publishes the first version with a null base', async () => {
  const { w, click } = await page()
  await click('會籍（期間制）')
  expect(w.text()).toContain('尚未設定，目前無法簽約')
  await w.get('input').setValue('會籍範本')
  await w.get('textarea').setValue('會籍條款')
  reply({ name: '會籍範本', body: '會籍條款', planType: 'TIME_BASED', version: 1, isActive: true })
  await click('發布新版本')
  expect(sent()).toEqual({ name: '會籍範本', body: '會籍條款', planType: 'TIME_BASED', baseVersion: null })
  expect(w.text()).not.toContain('尚未設定，目前無法簽約')
})

it('only shows current and past terms to the manager', async () => {
  const { w } = await page('manager')
  for (const text of [current.name, current.body, older.name, older.body]) expect(w.text()).toContain(text)
  expect(w.find('input, textarea').exists()).toBe(false)
  expect(w.text()).not.toMatch(/發布新版本|載入到編輯區|更新預覽|下載預覽/)
})

it('inserts server-provided fields at the caret', async () => {
  const { w, click } = await page()
  const editor = w.get('textarea').element
  editor.setSelectionRange(3, 3)
  await click('會員姓名')
  expect(editor.value).toBe('學員：{{會員姓名}}。')
  await click('測試欄位')
  expect(editor.value).toBe('學員：{{會員姓名}}{{測試欄位}}。')
})

it.each([[400, '不認得的欄位：{{會員性名}}'], [409, '範本已被更新，請重新載入']] as const)(
  'shows the API message and keeps both edits after HTTP %i', async (status, error) => {
    const { w, click } = await page()
    await w.get('input').setValue('新的名稱')
    await w.get('textarea').setValue('尚未發布 {{會員性名}}')
    request.mockResolvedValueOnce({ ok: false, status, json: async () => ({ error }) })
    await click('發布新版本')
    expect(w.get('[role=alert]').text()).toContain(error)
    expect(w.get('input').element.value).toBe('新的名稱')
    expect(w.get('textarea').element.value).toBe('尚未發布 {{會員性名}}')
  }
)

it('keeps separate drafts, guarding even the hidden draft on navigation and reload', async () => {
  const { w, click, leave } = await page()
  await w.get('input').setValue('甲')
  await w.get('textarea').setValue('計次')
  await click('會籍（期間制）')
  confirm.mockResolvedValueOnce(false)
  expect(await leave()).toBe(false)
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
  await w.get('textarea').setValue('期間')
  await click('教練課（計次）')
  expect(w.get('input').element.value).toBe('甲')
  expect(w.get('textarea').element.value).toBe('計次')
  confirm.mockResolvedValueOnce(false)
  await click('載入到編輯區')
  expect(w.get('textarea').element.value).toBe('計次')
  await click('會籍（期間制）')
  expect(w.get('textarea').element.value).toBe('期間')
})

it('previews text literally, removes stale results and requests a PDF via POST', async () => {
  const { w, click } = await page()
  reply({ text: '<b>示範學員</b>' })
  await click('更新預覽')
  expect(w.text()).toContain('<b>示範學員</b>')
  expect(sent()).toEqual({ planType: 'COUNT_BASED', body: current.body, format: 'text' })
  await w.get('textarea').setValue('第二份')
  expect(w.text()).not.toContain('示範學員')
  const download = vi.spyOn(window.HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:example')
  request.mockResolvedValueOnce({ ok: true, blob: async () => new Blob(['pdf']) })
  await click('下載預覽 PDF')
  expect(request).toHaveBeenLastCalledWith('/backend/api/contract-templates/preview', expect.objectContaining({ method: 'POST', credentials: 'include' }))
  expect(sent()).toEqual({ planType: 'COUNT_BASED', body: '第二份', format: 'pdf' })
  expect(download).toHaveBeenCalledOnce()
})

it('reloads after a conflict without losing edits and rebases the next publication', async () => {
  const { w, click } = await page()
  await w.get('input').setValue('我的版本')
  await w.get('textarea').setValue('我的條款')
  request.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: '版本衝突' }) })
  await click('發布新版本')
  const latest = { ...current, name: '最新版本', version: 3 }
  reply({ templates: [latest, { ...current, isActive: false }, older], fields: ['會員姓名'] })
  await click('載入最新版本')
  expect(w.get('input').element.value).toBe('我的版本')
  expect(w.get('textarea').element.value).toBe('我的條款')
  expect(w.findAll('summary')).toHaveLength(2)
  reply({ ...latest, version: 4 })
  await click('發布新版本')
  expect(sent()).toMatchObject({ baseVersion: 3, name: '我的版本', body: '我的條款' })
})

it('retries a failed initial load', async () => {
  request.mockRejectedValueOnce(new Error('offline'))
  const { w, click } = await page()
  expect(w.get('[role=alert]').text()).toContain('無法載入')
  await click('重試')
  expect(w.get('textarea').element.value).toBe(current.body)
})

it('shows the PDF error instead of downloading an error response', async () => {
  const { w, click } = await page()
  request.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: '不認得的欄位' }) })
  await click('下載預覽 PDF')
  expect(w.get('[role=alert]').text()).toContain('不認得的欄位')
})
