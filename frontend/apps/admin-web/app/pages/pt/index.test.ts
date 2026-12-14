import { mount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { expect, it, vi } from 'vitest'
import Page from './index.vue'

it.each(['manager', 'staff'])('limits cancellation controls for %s', async role => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ user: ref({ role }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  const cancel = vi.fn()
  vi.stubGlobal('usePtSessions', () => ({
    list: vi.fn().mockResolvedValue({ data: [{ id: '1', sessionDate: '2030-02-01', startTime: '12:00',
      endTime: '13:00', status: 'BOOKED', memberName: '陳學員', coachName: '林教練' }], pagination: { totalPages: 1 } }),
    cancel
  }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  vi.stubGlobal('useConfirm', () => ({ confirm: vi.fn().mockResolvedValue(true) }))
  const page = mount(Page)
  await flushPromises()
  expect(page.text()).toContain('陳學員')
  const button = page.findAll('button').find(b => b.text() === '取消預約')
  expect(Boolean(button)).toBe(role === 'manager')
  if (button) {
    await button.trigger('click')
    await flushPromises()
    expect(cancel).toHaveBeenCalledWith('1')
  }
  page.unmount()
})

it('returns to the previous page after cancelling the last booking on a page', async () => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'manager' }) }))
  const row = { id: 'last', memberName: '學員', startTime: '10:00', endTime: '11:00', status: 'BOOKED' }
  let cancelled = false
  const list = vi.fn(async ({ page }: { page: number }) => ({
    data: page === 2 && cancelled ? [] : [row], pagination: { totalPages: cancelled ? 1 : 2 }
  }))
  vi.stubGlobal('usePtSessions', () => ({ list, cancel: () => { cancelled = true } }))
  vi.stubGlobal('useConfirm', () => ({ confirm: () => true }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  const wrapper = mount(Page)
  await flushPromises()
  await wrapper.findAll('button').find(b => b.text() === '下一頁')!.trigger('click')
  await flushPromises()
  await wrapper.findAll('button').find(b => b.text() === '取消預約')!.trigger('click')
  await flushPromises()
  expect(list.mock.lastCall?.[0].page).toBe(1)
  wrapper.unmount()
})

it('labels how attendance was recorded', async () => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'staff' }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  const row = { sessionDate: '2030-02-01', startTime: '12:00', endTime: '13:00', status: 'COMPLETED', memberName: '學員', coachName: '教練' }
  vi.stubGlobal('usePtSessions', () => ({ list: vi.fn().mockResolvedValue({ data: [
    { ...row, id: 'qr', attendanceMethod: 'QR' }, { ...row, id: 'manual', attendanceMethod: 'MANUAL' }, { ...row, id: 'cron', status: 'NO_SHOW', attendanceMethod: null },
  ], pagination: { totalPages: 1 } }), cancel: vi.fn() }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  vi.stubGlobal('useConfirm', () => ({ confirm: vi.fn() }))
  const page = mount(Page)
  await flushPromises()
  expect(page.findAll('.method').map(b => b.text())).toEqual(['QR', '手動', '未記錄'])
  page.unmount()
})
