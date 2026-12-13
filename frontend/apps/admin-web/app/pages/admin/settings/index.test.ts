import { expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { computed, onMounted, reactive, ref } from 'vue'
import SettingsPage from './index.vue'

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('~/composables/core/useFetch', () => ({ useFetch: () => ({ apiFetch }) }))
vi.mock('~/composables/useAuthV2', () => ({ useAuthV2: () => ({ user: ref({ role: 'admin' }) }) }))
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
  await page.findAll('input[type="text"]')[0]!.setValue('21，7')
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(apiFetch).toHaveBeenLastCalledWith('/tenant/settings', expect.objectContaining({
    method: 'PATCH', body: { system: expect.objectContaining({
      payrollSettings: expect.objectContaining({ commissionPercent: 2.5, commissionStartDate: '2026-11-15' }),
      bookingSettings: expect.objectContaining({ groupClassesEnabled: true, advanceBookingDays: 21, deductNoShow: true }),
      businessSettings: expect.objectContaining({ allowCrossBranchEntry: false }),
      notificationSettings: expect.objectContaining({ contractExpiryDays: [21, 7] })
    }) }
  }))
  expect(page.text()).not.toContain('日期格式')
  page.unmount()
})
