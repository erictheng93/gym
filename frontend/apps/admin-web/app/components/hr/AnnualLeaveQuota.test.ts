import { flushPromises, mount } from '@vue/test-utils'
import { computed, onMounted, ref, watch } from 'vue'
import { beforeEach, expect, it, vi } from 'vitest'
import AnnualLeaveQuota from './AnnualLeaveQuota.vue'

const api = { fetchAnnualQuotas: vi.fn(), saveAnnualQuota: vi.fn() }
vi.mock('~/composables/hr/useLeaveRequests', () => ({ useLeaveRequests: () => api }))
const toast = { success: vi.fn(), error: vi.fn() }
const employee = { employee_id: 'e1', full_name: '王小明', employee_code: 'E1', hire_date: '2025-01-01', branch_name: '總店',
  total_days: null, carried_over_days: null, used_days: null, pending_days: null }

beforeEach(() => {
  vi.resetAllMocks()
  for (const [key, value] of Object.entries({ computed, onMounted, ref, watch })) vi.stubGlobal(key, value)
  vi.stubGlobal('useToast', () => toast)
})
const mountQuota = async () => {
  const wrapper = mount(AnnualLeaveQuota, { global: { stubs: { LoadingState: true, EmptyState: true } } })
  await flushPromises()
  return wrapper
}

it('saves a first quota, then refuses one below the days already taken', async () => {
  api.fetchAnnualQuotas.mockResolvedValue([employee])
  api.saveAnnualQuota.mockResolvedValue({ total_days: 7, carried_over_days: 0, used_days: 3, pending_days: 1 })
  const wrapper = await mountQuota()
  expect(wrapper.emitted('loaded')).toEqual([[1]])
  expect(wrapper.text()).toContain('未設定')
  const save = wrapper.get('.quota-row button')
  expect(save.attributes('disabled')).toBeDefined()
  await wrapper.findAll('input')[0]!.setValue('7')
  await save.trigger('click')
  await flushPromises()
  expect(api.saveAnnualQuota).toHaveBeenCalledWith('e1', expect.any(Number), 7, 0)
  expect(wrapper.text()).not.toContain('未設定')
  expect(save.attributes('disabled')).toBeDefined()

  await wrapper.findAll('input')[0]!.setValue('3')
  expect(wrapper.text()).toContain('不可低於已使用與待審核的 4 天')
  expect(save.attributes('disabled')).toBeDefined()
  await wrapper.findAll('input')[0]!.setValue('7.3')
  expect(wrapper.text()).toContain('最小單位 0.5 天')
})

it('keeps the entered days when saving fails', async () => {
  api.fetchAnnualQuotas.mockResolvedValue([employee])
  api.saveAnnualQuota.mockRejectedValue(new Error('離線'))
  const wrapper = await mountQuota()
  await wrapper.findAll('input')[0]!.setValue('7')
  await wrapper.get('.quota-row button').trigger('click')
  await flushPromises()
  expect(toast.error).toHaveBeenCalled()
  expect(wrapper.findAll('input')[0]!.element.value).toBe('7')
  expect(wrapper.text()).toContain('未設定')
})
