import { expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { computed, onMounted, reactive, ref } from 'vue'
import SettingsPage from './index.vue'

const apiFetch = vi.hoisted(() => vi.fn())
const viewer = vi.hoisted(() => ({ role: 'admin', permissions: {} as Record<string, Record<string, boolean>> }))
vi.mock('~/composables/core/useFetch', () => ({ useFetch: () => ({ apiFetch }) }))
vi.mock('~/composables/useAuthV2', () => ({ useAuthV2: () => ({ user: ref(viewer) }) }))
vi.stubGlobal('definePageMeta', vi.fn())
vi.stubGlobal('onMounted', onMounted)
vi.stubGlobal('ref', ref)
vi.stubGlobal('reactive', reactive)
vi.stubGlobal('computed', computed)
vi.stubGlobal('useTenant', () => ({ fetchTenantInfo: vi.fn() }))
vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))

it('loads the effective settings and saves reminder offsets as numbers with the edited controls', async () => {
  apiFetch.mockResolvedValueOnce({ data: { settings: { system: {
    securitySettings: { maxLoginAttempts: 4 }, bookingSettings: { cancelBeforeHours: 0 },
    businessSettings: { allowCrossBranchEntry: true },
    notificationSettings: { contractExpiryDays: [30, 7], classReminderHours: [24, 2] }
  } } } }).mockResolvedValueOnce({ data: {} })
  const page = mount(SettingsPage)
  await flushPromises()
  expect(page.get('input[aria-label="登入失敗鎖定次數"]').element).toHaveProperty('value', '4')
  await page.get('button[aria-label="允許跨分店入場"]').trigger('click')
  await page.get('button[aria-label="開放團課"]').trigger('click')
  await page.get('button[aria-label="未到場扣堂"]').trigger('click')
  await page.get('input[aria-label="最早可預約時間"]').setValue('21')
  await page.get('input[aria-label="銷售佣金比例"]').setValue('2.5')
  await page.get('input[aria-label="佣金起算日"]').setValue('2026-11-15')
  const startMonth = page.get('select[aria-label="薪資起算月"]')
  const nextMonth = startMonth.findAll('option')[1]!.element.value
  await startMonth.setValue(nextMonth)
  expect(page.get('input[aria-label="佣金起算日"]').attributes('min')).toBe(nextMonth + '-01')
  await page.findAll('input[type="text"]')[0]!.setValue('21，7')
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(apiFetch).toHaveBeenLastCalledWith('/tenant/settings', expect.objectContaining({
    method: 'PATCH', body: { system: expect.objectContaining({
      payrollSettings: expect.objectContaining({ commissionPercent: 2.5, commissionStartDate: '2026-11-15', payrollStartPeriod: nextMonth }),
      bookingSettings: expect.objectContaining({ groupClassesEnabled: true, advanceBookingDays: 21, deductNoShow: true }),
      businessSettings: expect.objectContaining({ allowCrossBranchEntry: false }),
      notificationSettings: expect.objectContaining({ contractExpiryDays: [21, 7] })
    }) }
  }))
  expect(page.text()).not.toContain('日期格式')
  page.unmount()
})

it('keeps an old start month selectable and saves null when cleared', async () => {
  apiFetch.mockReset().mockResolvedValueOnce({ data: { settings: { system: { payrollSettings: { payrollStartPeriod: '2020-01' } } } } })
    .mockResolvedValueOnce({ data: {} })
  const page = mount(SettingsPage)
  await flushPromises()
  const startMonth = page.get('select[aria-label="薪資起算月"]')
  expect(startMonth.element).toHaveProperty('value', '2020-01')
  await startMonth.findAll('option')[0]!.setValue()
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(apiFetch).toHaveBeenLastCalledWith('/tenant/settings', expect.objectContaining({
    body: { system: expect.objectContaining({ payrollSettings: expect.objectContaining({ payrollStartPeriod: null }) }) }
  }))
  page.unmount()
})

it('shows front desk only the commission rate and the support contacts and saves only those', async () => {
  viewer.role = 'staff'
  viewer.permissions = { settings: { update: true }, support: { update: true } }
  apiFetch.mockReset().mockResolvedValueOnce({ data: { commissionPercent: 2.5 } }).mockResolvedValueOnce({ data: { lineId: '@old', email: '' } }).mockResolvedValue({ data: {} })
  const page = mount(SettingsPage)
  await flushPromises()
  expect(apiFetch).toHaveBeenCalledWith('/tenant/commission')
  expect(page.findAll('input')).toHaveLength(3)
  expect(page.findAll('[role="switch"], nav')).toHaveLength(0)
  const rate = page.get('input[aria-label="銷售佣金比例"]')
  expect(rate.element).toHaveProperty('value', '2.5')
  await rate.setValue('3')
  await page.get('input[type="email"]').setValue('help@gym.test')
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(apiFetch).toHaveBeenCalledWith('/tenant/commission', { method: 'PATCH', body: { commissionPercent: 3 } })
  expect(apiFetch).toHaveBeenLastCalledWith('/tenant/support', { method: 'PATCH', body: { lineId: '@old', email: 'help@gym.test', faq: [] } })
  page.unmount()
  viewer.role = 'admin'
})

it('adds, reorders and deletes the questions members see', async () => {
  viewer.role = 'staff'
  viewer.permissions = { support: { update: true } }
  const [a, b] = [{ question: 'A', answer: 'a' }, { question: 'B', answer: 'b' }]
  apiFetch.mockReset().mockResolvedValue({ data: { lineId: '', email: '', faq: [a, b] } })
  const page = mount(SettingsPage)
  await flushPromises()
  await page.get('[aria-label="上移第 2 題"]').trigger('click')
  await page.get('[aria-label="刪除第 2 題"]').trigger('click')
  await page.findAll('button').find(button => button.text() === '新增問題')!.trigger('click')
  await page.get('[aria-label="第 2 題問題"]').setValue('C')
  await page.get('[aria-label="第 2 題答案"]').setValue('c')
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(apiFetch).toHaveBeenLastCalledWith('/tenant/support', { method: 'PATCH', body: { lineId: '', email: '', faq: [b, { question: 'C', answer: 'c' }] } })
  page.unmount()
  viewer.role = 'admin'
})

it.each([
  ['support', '/tenant/support', '/tenant/commission', 2],
  ['settings', '/tenant/commission', '/tenant/support', 1]
])('front desk granted only %s sees and saves only %s', async (key, allowed, refused, fields) => {
  viewer.role = 'staff'
  viewer.permissions = { [key]: { update: true } }
  apiFetch.mockReset().mockResolvedValue({ data: { commissionPercent: 2.5, lineId: '', email: '' } })
  const page = mount(SettingsPage)
  await flushPromises()
  expect(page.findAll('input')).toHaveLength(fields)
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(apiFetch.mock.calls.map(([path]) => path)).toEqual([allowed, allowed])
  expect(apiFetch).not.toHaveBeenCalledWith(refused, expect.anything())
  page.unmount()
  viewer.role = 'admin'
})

it('says the commission was saved when only the support save fails', async () => {
  viewer.role = 'staff'
  viewer.permissions = { settings: { update: true }, support: { update: true } }
  const error = vi.fn()
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error }))
  apiFetch.mockReset().mockResolvedValueOnce({ data: { commissionPercent: 2.5 } }).mockResolvedValueOnce({ data: { lineId: '', email: '' } })
    .mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(new Error('offline'))
  const page = mount(SettingsPage)
  await flushPromises()
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(error).toHaveBeenCalledWith('佣金比例已儲存，但客服資訊儲存失敗：offline')
  page.unmount()
  viewer.role = 'admin'
})

it('does not save the defaults over the tenant settings when loading failed', async () => {
  apiFetch.mockReset().mockRejectedValueOnce(new Error('offline'))
  const page = mount(SettingsPage)
  await flushPromises()
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(apiFetch).toHaveBeenCalledTimes(1)
  expect(page.get('button[type="submit"]').attributes('disabled')).toBeDefined()
  page.unmount()
})
