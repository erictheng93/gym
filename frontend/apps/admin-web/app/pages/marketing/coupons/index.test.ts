import { mount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { expect, it, vi } from 'vitest'
import Page from './index.vue'

const coupon = { id: 'c1', name: '新春', code: 'NY', discountType: 'FIXED', discountValue: '100', validFrom: '2020-01-01', validUntil: '2099-01-01', isActive: true }

async function open(role: string) {
  const coupons = ref([{ ...coupon }])
  let finish!: (value: unknown) => void
  const setCouponActive = vi.fn(() => new Promise(resolve => { finish = resolve }))
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  vi.stubGlobal('useConfirm', () => ({ confirm: vi.fn().mockResolvedValue(true) }))
  vi.stubGlobal('useAuth', () => ({ user: ref({ role }) }))
  vi.stubGlobal('useCoupons', () => ({
    coupons, totalCount: ref(1), isLoading: ref(false), fetchCoupons: vi.fn(), setCouponActive,
    getCouponState: (c: { isActive: boolean }) => c.isActive ? 'ACTIVE' : 'INACTIVE',
    getStatusLabel: (s: string) => s, getStatusVariant: () => 'default'
  }))
  const page = mount(Page, {
    global: { stubs: { NuxtLink: true, PageHeader: true, DataPagination: true, AppBadge: true, MarketingCouponTicket: { template: '<div><slot /></div>' } } }
  })
  await flushPromises()
  return { page, coupons, setCouponActive, finish: (value: unknown) => finish(value) }
}

it('waits for the server before it shows a coupon as disabled', async () => {
  const { page, coupons, setCouponActive, finish } = await open('manager')
  await page.find('button.btn-danger').trigger('click')
  await flushPromises()

  const button = page.find('button.btn-danger')
  expect(button.text()).toBe('停用中...')
  expect(button.attributes('disabled')).toBeDefined()
  expect(coupons.value[0]!.isActive).toBe(true)
  await button.trigger('click')
  expect(setCouponActive).toHaveBeenCalledTimes(1)

  finish({ id: 'c1', isActive: false })
  await flushPromises()
  expect(coupons.value[0]).toMatchObject({ isActive: false, name: '新春' })
})

it('hides disable from a role the backend refuses', async () => {
  const { page } = await open('staff')
  expect(page.find('button.btn-danger').exists()).toBe(false)
})
