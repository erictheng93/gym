import { flushPromises, mount } from '@vue/test-utils'
import { computed, onMounted, ref, watch } from 'vue'
import { beforeEach, expect, it, vi } from 'vitest'
import { MESSAGES } from '~/constants'
import MakeupPage from './makeup.vue'

const fixture = { id: 'request', employee: { full_name: '員工' }, makeup_type: 'CHECK_IN',
  request_status: 'PENDING', target_date: '2026-03-10', requested_check_in: '08:00' }
const actions = {
  applyMakeup: vi.fn(), reviewMakeup: vi.fn(), cancelMakeup: vi.fn(), fetchMakeupRequests: vi.fn(), fetchPendingMakeupApprovals: vi.fn(),
  makeupRequests: ref([fixture]), pendingMakeupApprovals: ref([fixture]), makeupTotalCount: ref(1), isMakeupLoading: ref(false)
}
vi.mock('~/composables/hr', () => ({ useMakeupRequests: () => actions }))
const toast = { success: vi.fn(), error: vi.fn() }
const confirm = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  actions.pendingMakeupApprovals.value = [fixture]
  actions.makeupRequests.value = [{ ...fixture }]
  for (const [key, value] of Object.entries({ computed, ref, onMounted, watch })) vi.stubGlobal(key, value)
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ currentEmployee: ref({ id: 'actor', branch_id: 'b1' }), checkAuth: vi.fn() }))
  vi.stubGlobal('useToast', () => toast)
  vi.stubGlobal('useConfirm', () => ({ confirm }))
})
const mountPage = () => mount(MakeupPage, { global: { stubs: {
  PageContainer: { template: '<div><slot /></div>' }, teleport: true, NuxtLink: true, AppBadge: true,
  EmptyState: true, LoadingState: true, DataPagination: true
} } })

it.each([['APPROVE', '.btn-approve'], ['REJECT', '.btn-reject']])('closes the dialog at once on %s, keeps notes after a refusal, then removes the row', async (action, selector) => {
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('.segmented button')[1]!.trigger('click')
  await wrapper.get('.q-act ' + selector).trigger('click')
  await wrapper.get('textarea').setValue('已確認')
  let refuse!: (error: Error) => void
  actions.reviewMakeup.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject })).mockResolvedValueOnce(fixture)
  await wrapper.get('.modal-footer button:last-child').trigger('click')
  expect(wrapper.find('textarea').exists()).toBe(false)
  expect(wrapper.get('.q-act').text()).toBe('處理中…')
  expect(wrapper.get('.q-act button').attributes('disabled')).toBeDefined()
  refuse(new Error('Conflict'))
  await flushPromises()
  expect(toast.error).toHaveBeenCalledWith('Conflict')
  expect(toast.success).not.toHaveBeenCalled()
  await wrapper.get('.q-act ' + selector).trigger('click')
  expect(wrapper.get('textarea').element.value).toBe('已確認')
  await wrapper.get('.modal-footer button:last-child').trigger('click')
  await flushPromises()
  expect(actions.reviewMakeup).toHaveBeenLastCalledWith('request', 'actor', action, '已確認')
  expect(wrapper.find('.q-act').exists()).toBe(false)
  expect(actions.fetchPendingMakeupApprovals).toHaveBeenCalledTimes(2)
  wrapper.unmount()
})

it('dismisses a review without submitting and lets the applicant decline, fail, and retry cancellation', async () => {
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('.segmented button')[1]!.trigger('click')
  await wrapper.get('.q-act .btn-approve').trigger('click')
  await wrapper.get('.modal-footer .btn-ghost').trigger('click')
  expect(actions.reviewMakeup).not.toHaveBeenCalled()
  await wrapper.findAll('.segmented button')[0]!.trigger('click')
  const cancel = wrapper.get('[title="取消申請"]')
  confirm.mockResolvedValueOnce(false).mockResolvedValue(true)
  await cancel.trigger('click')
  await flushPromises()
  expect(actions.cancelMakeup).not.toHaveBeenCalled()
  actions.cancelMakeup.mockRejectedValueOnce(new Error('已處理')).mockResolvedValueOnce(fixture)
  await cancel.trigger('click')
  await flushPromises()
  expect(toast.error).toHaveBeenCalledWith('已處理')
  expect(toast.success).not.toHaveBeenCalled()
  await cancel.trigger('click')
  await flushPromises()
  expect(actions.cancelMakeup).toHaveBeenLastCalledWith('request', 'actor')
  expect(toast.success).toHaveBeenCalledWith(MESSAGES.SUCCESS.MAKEUP_CANCELLED)
  wrapper.unmount()
})

it('returns to page 1 and fetches exactly once when the status filter changes', async () => {
  const wrapper = mountPage()
  await flushPromises()
  const vm = wrapper.vm as any
  vm.currentPage = 3
  await flushPromises()
  actions.fetchMakeupRequests.mockClear()
  vm.selectedStatus = 'PENDING'
  await flushPromises()
  expect(vm.currentPage).toBe(1)
  expect(actions.fetchMakeupRequests).toHaveBeenCalledTimes(1)
  expect(actions.fetchMakeupRequests).toHaveBeenCalledWith(expect.objectContaining({ status: 'PENDING', page: 1 }))
  wrapper.unmount()
})

it('labels an overnight make-up shift instead of rejecting it', async () => {
  const wrapper = mountPage()
  await flushPromises()
  const vm = wrapper.vm as any
  vm.showApplyModal = true
  Object.assign(vm.applyForm, { requestedCheckIn: '22:00', requestedCheckOut: '06:00' })
  await flushPromises()
  expect(wrapper.text()).toContain('下班時間為隔天')
  Object.assign(vm.applyForm, { targetDate: '2026-03-10', reason: '夜班' })
  await flushPromises()
  await wrapper.findAll('button').find(b => b.text() === '提交申請')!.trigger('click')
  await flushPromises()
  expect(actions.applyMakeup).toHaveBeenCalledWith(expect.objectContaining({ requestedCheckIn: '22:00', requestedCheckOut: '06:00', branchId: 'b1' }))
  vm.showApplyModal = true
  Object.assign(vm.applyForm, { requestedCheckIn: '22:00' })
  vm.applyForm.requestedCheckOut = '23:00'
  await flushPromises()
  expect(wrapper.text()).not.toContain('下班時間為隔天')
  wrapper.unmount()
})

it('shows the reviewer the shift length and a next-day check-out, in the list and before confirming', async () => {
  actions.pendingMakeupApprovals.value = [
    { ...fixture, makeup_type: 'BOTH', requested_check_in: '09:00', requested_check_out: '08:00', work_hours: 23, next_day_check_out: true },
    { ...fixture, id: 'day', work_hours: 8.5, next_day_check_out: false }, { ...fixture, id: 'open', work_hours: null }] as any
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('.segmented button')[1]!.trigger('click')
  expect(wrapper.findAll('.shift').map(tag => [tag.text(), tag.classes('badge-warning')]))
    .toEqual([['隔天下班 · 工時 23 小時', true], ['工時 8.5 小時', false]])
  await wrapper.get('.q-act .btn-approve').trigger('click')
  expect(wrapper.get('.review-confirmation').text()).toContain('隔天下班 · 工時 23 小時')
  wrapper.unmount()
})

it('says the approvals could not be loaded instead of claiming there are none', async () => {
  actions.pendingMakeupApprovals.value = []
  ;(actions as Record<string, unknown>).isPendingMakeupFailed = ref(true)
  const wrapper = mountPage()
  await flushPromises()
  await wrapper.findAll('.segmented button')[1]!.trigger('click')
  expect(wrapper.find('empty-state-stub').attributes('title')).toBe('無法載入待審核申請')
  delete (actions as Record<string, unknown>).isPendingMakeupFailed
  wrapper.unmount()
})
