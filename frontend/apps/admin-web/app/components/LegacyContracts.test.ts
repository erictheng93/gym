import { beforeEach, expect, it, vi } from 'vitest'
import { computed, onMounted, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import LegacyContracts from './LegacyContracts.vue'
import type { ContractView } from '~/composables/useContracts'

const api = vi.fn()
vi.mock('~/composables/core/useFetch', () => ({ useFetch: () => ({ apiFetch: api }) }))
const date = '2022-12-31T17:00:01Z'
const row = { id: 'a', title: '虛構標題', signedAt: date, linked: false }
const doc = {
  ...row, version: '101', coachName: '吳教練', createdAt: date, updatedAt: date, contract: null, linkReason: null,
  content: '虛構正文\n<b>第二行</b>', signature: [[{ x: -20, y: 30 }], [{ x: 0, y: -5 }, { x: 50, y: 10 }]]
}
const contract = { id: 'c', contractNo: 'C100', plan: { name: '套票' }, startDate: '2023-01-03', soldCounts: 8 } as ContractView
const list = '/members/m/legacy-contracts'
const read = list + '/a'
const calls = (url: string) => api.mock.calls.filter(([path]) => path === url)
beforeEach(() => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('onMounted', onMounted)
  api.mockReset().mockResolvedValue({ data: [row] })
})
async function show(manager = true, contracts = [contract]) {
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: manager ? 'manager' : 'staff' }) }))
  const w = mount(LegacyContracts, {
    props: { memberId: 'm', contracts },
    global: { stubs: {
      AppModal: { props: ['modelValue', 'dismissible'], template: '<div v-if="modelValue" role="dialog"><slot/><slot name="footer"/></div>' },
      NuxtLink: { props: ['to'], template: '<a :href="to"><slot/></a>' }
    } }
  })
  await flushPromises()
  const button = (label: string, index = 0) => w.findAll('button').filter(b => b.text() === label)[index]!
  const click = async (label: string, index = 0) => {
    await button(label, index).trigger('click')
    await flushPromises()
  }
  return { w, button, click }
}

it('hides an empty history', async () => {
  api.mockResolvedValueOnce({ data: [] })
  expect((await show()).w.text()).toBe('')
  expect(calls(list)).toHaveLength(1)
})

it('retries a failed list without giving front desk access to full text', async () => {
  api.mockRejectedValueOnce(new Error('清單失敗'))
  const { w, click } = await show(false)
  expect(w.text()).toContain('清單失敗')
  await click('重試')
  expect(w.text()).toContain(row.title)
  expect(w.text()).toContain('2023/01/01')
  expect(w.text()).not.toContain('查看')
  expect(api.mock.calls.map(([path]) => path)).toEqual([list, list])
})

it('shows literal multiline text, Taipei time and all strokes, then forgets the document', async () => {
  const { w, click } = await show()
  expect(w.text()).toContain('開啟全文會留下查閱紀錄')
  api.mockResolvedValueOnce({ data: doc })
  await click('查看')
  expect(w.get('article').element.textContent).toBe(doc.content)
  expect(w.find('b').exists()).toBe(false)
  expect(w.text()).toMatch(/2023\/01\/01\s01:00:01/)
  expect(w.text()).toContain('文件編號：a')
  const svg = w.get('svg[role=img][aria-label="會員簽名"]')
  expect(svg.element.getAttribute('viewBox')).toBe('-30 -15 90 55')
  expect(svg.findAll('path').map(p => p.attributes('d'))).toEqual(['M -20 30 L -20 30', 'M 0 -5 L 50 10'])
  await click('關閉')
  expect(w.text()).not.toContain('虛構正文')
  api.mockRejectedValueOnce(new Error('查閱失敗'))
  await click('查看')
  expect(w.text()).toContain('查閱失敗')
  expect(w.text()).not.toContain('虛構正文')
})

it('keeps the text when ink and contract options are unavailable', async () => {
  const { w, click } = await show(true, [])
  api.mockResolvedValueOnce({ data: { ...doc, signature: null } })
  await click('查看')
  for (const text of ['筆跡無法顯示', '這位會員沒有可連結的合約', '虛構正文']) expect(w.text()).toContain(text)
})

it('links and unlinks, refreshing summaries without recording any more reads', async () => {
  const { w, click, button } = await show()
  api.mockResolvedValueOnce({ data: doc })
  await click('查看')
  expect(button('連結合約').element.disabled).toBe(true)
  expect(w.get('select').text()).toMatch(/C100.*套票.*2023-01-03.*8 堂/)
  await w.get('select').setValue('c')
  await w.get('textarea').setValue('  ')
  expect(button('連結合約').element.disabled).toBe(true)
  await w.get('textarea').setValue(' 核對 ')
  let resolve!: (data: unknown) => void
  api.mockReturnValueOnce(new Promise(r => { resolve = r })).mockResolvedValueOnce({ data: [{ ...row, linked: true }] })
  await click('連結合約')
  expect(button('關閉').element.disabled).toBe(true)
  expect(button('處理中…').element.disabled).toBe(true)
  resolve({ data: { contract, version: '102', linked: true, linkReason: '核對' } })
  await flushPromises()
  expect(w.get('a').attributes('href')).toBe('/contracts/c')
  expect(w.text()).toContain('核對')
  expect(button('解除連結').element.disabled).toBe(true)
  await w.get('textarea').setValue('更正')
  api.mockResolvedValueOnce({ data: { linked: false, linkReason: '更正', contract: null } })
  await click('解除連結')
  expect(w.find('select').exists()).toBe(true)
  expect(calls(read + '/link').map(([, options]) => options)).toEqual([
    { method: 'PUT', body: { contractId: 'c', reason: '核對', expectedVersion: '101' } },
    { method: 'PUT', body: { contractId: null, reason: '更正', expectedVersion: '102' } }
  ])
  expect(calls(list)).toHaveLength(3)
  expect(calls(read)).toHaveLength(1)
})

it('keeps the reason and does not reread after a conflict', async () => {
  const { w, click } = await show()
  api.mockResolvedValueOnce({ data: { ...doc, linked: true } })
  await click('查看')
  expect(w.text()).toContain('已連結其他分店的合約')
  await w.get('textarea').setValue('更正')
  api.mockRejectedValueOnce(new Error('連結已變更，請關閉後重新開啟'))
  await click('解除連結')
  expect(w.text()).toContain('連結已變更')
  expect(w.get('textarea').element.value).toBe('更正')
  expect(calls(read)).toHaveLength(1)
})

it('discards a late response from a previously closed document', async () => {
  api.mockResolvedValueOnce({ data: [row, { ...row, id: 'b', title: '乙' }] })
  const { w, click } = await show()
  let resolve!: (data: unknown) => void
  api.mockReturnValueOnce(new Promise(r => { resolve = r }))
  await click('查看')
  await click('關閉')
  api.mockResolvedValueOnce({ data: { ...doc, id: 'b', content: '乙文件' } })
  await click('查看', 1)
  resolve({ data: doc })
  await flushPromises()
  expect(w.get('article').text()).toBe('乙文件')
})

it('does not show a late error from one document on another', async () => {
  api.mockResolvedValueOnce({ data: [row, { ...row, id: 'b', title: '乙' }] })
  const { w, click } = await show()
  let reject!: (error: Error) => void
  api.mockReturnValueOnce(new Promise((_, r) => { reject = r }))
  await click('查看')
  await click('關閉')
  api.mockResolvedValueOnce({ data: { ...doc, id: 'b', content: '乙文件' } })
  await click('查看', 1)
  reject(new Error('甲查閱失敗'))
  await flushPromises()
  expect(w.text()).not.toContain('甲查閱失敗')
  expect(w.get('article').text()).toBe('乙文件')
})
