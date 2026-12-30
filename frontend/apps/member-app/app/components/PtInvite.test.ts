import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import PtInvite from './PtInvite.vue'

const groupId = '00000000-0000-4000-8000-000000000100'
const group = { coachName: '陳教練', branchName: '北店', sessionDate: '2099-01-05', startTime: '09:00:00',
  endTime: '10:00:00', groupCount: 1, groupSize: 2, joined: false }
afterEach(() => vi.unstubAllGlobals())

async function preview(data: typeof group | null, join = groupId) {
  vi.stubGlobal('useRoute', () => ({ query: { join, openExternalBrowser: '1', tab: 'pt' } }))
  const replace = vi.fn()
  vi.stubGlobal('useRouter', () => ({ replace }))
  const api = vi.fn()
  if (data) api.mockResolvedValue({ success: true, data })
  else api.mockRejectedValue({ status: 404, data: { error: '找不到這堂課，可能已取消' } })
  vi.stubGlobal('useSessionFetch', () => api)
  vi.stubGlobal('useMemberAuth', () => ({ getAuthHeader: () => ({}) }))
  const card = mount(PtInvite)
  await flushPromises()
  return { card, replace, api }
}

it('previews the lesson and joins only on confirmation, clearing the invite query', async () => {
  const { card, replace, api } = await preview(group)
  for (const text of ['陳教練', '北店', '2099-01-05', '09:00', '10:00', '剩餘 1 個名額', '若無法登入，請改用手機瀏覽器開啟']) {
    expect(card.text()).toContain(text)
  }
  expect(api).toHaveBeenCalledTimes(1)
  await card.findAll('button').find(b => b.text() === '確認加入')!.trigger('click')
  await flushPromises()
  expect(api).toHaveBeenLastCalledWith(expect.stringContaining('/groups/' + groupId), expect.objectContaining({ method: 'POST' }))
  expect(replace).toHaveBeenCalledWith(expect.objectContaining({ query: { tab: 'pt' } }))
  expect(card.emitted('joined')).toHaveLength(1)
  card.unmount()
})

it.each([
  [{ ...group, groupCount: 2 }, '額滿'],
  [{ ...group, joined: true }, '已在這堂課'],
  [{ ...group, sessionDate: '2000-01-01' }, '已開始'],
  [null, '找不到這堂課'],
] as const)('explains why an unavailable lesson cannot be joined (%s)', async (data, reason) => {
  const { card, replace } = await preview(data)
  expect(card.text()).toContain(reason)
  expect(card.text()).not.toContain('確認加入')
  await card.findAll('button').find(b => b.text() === '關閉')!.trigger('click')
  expect(replace).toHaveBeenCalledWith(expect.objectContaining({ query: { tab: 'pt' } }))
  card.unmount()
})

it('keeps malformed links off screen without a request', async () => {
  const { card, api } = await preview(group, 'https://example.com')
  expect(card.text()).toBe('')
  expect(api).not.toHaveBeenCalled()
})

it('removes stale availability when the last seat is taken during confirmation', async () => {
  const { card, api, replace } = await preview(group)
  api.mockRejectedValueOnce({ data: { code: 'GROUP_FULL', error: '這堂課已額滿' } })
  await card.findAll('button').find(b => b.text() === '確認加入')!.trigger('click')
  await flushPromises()
  expect(card.text()).toContain('這堂課已額滿')
  expect(card.text()).not.toContain('剩餘 1 個名額')
  expect(card.text()).not.toContain('確認加入')
  expect(replace).not.toHaveBeenCalled()
  card.unmount()
})
