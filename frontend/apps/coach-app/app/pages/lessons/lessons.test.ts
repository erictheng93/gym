import { flushPromises, mount } from '@vue/test-utils'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import Lessons from './index.vue'

afterEach(() => vi.unstubAllGlobals())

async function lessons(deletePlan: () => Promise<unknown>) {
  for (const [key, value] of Object.entries({ computed, onBeforeUnmount, onMounted, ref })) vi.stubGlobal(key, value)
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  vi.stubGlobal('confirm', () => true)
  const plans = ref([{ id: 'a', title: '甲' }, { id: 'b', title: '乙' }])
  const total = ref(21)
  const refillPlans = vi.fn()
  vi.stubGlobal('useLessonPlans', () => ({
    plans, total, refillPlans, deletePlan, fetchPlans: vi.fn(), templates: ref([]), categories: ref([]),
    loading: ref(false), templatesLoading: ref(false), listError: ref(''), templatesError: ref(''), templatesTotal: ref(0),
  }))
  const page = mount(Lessons, { global: { stubs: { NuxtLink: true } } })
  await flushPromises()
  await page.get('[aria-label="刪除教案"]').trigger('click')
  return { page, refillPlans, titles: () => page.findAll('.t').map(t => t.text()) }
}

it('removes a deleted plan and its count at once, then fills the page again', async () => {
  let finish!: (v: unknown) => void
  const { page, titles, refillPlans } = await lessons(() => new Promise(resolve => { finish = resolve }))
  expect(titles()).toEqual(['乙'])
  expect(page.get('.loadmore').text()).toContain('1 / 20')
  finish({ success: true })
  await flushPromises()
  expect(titles()).toEqual(['乙'])
  expect(refillPlans).toHaveBeenCalledWith({ is_template: false, search: undefined, limit: 19, offset: 1 })
})

it('puts a refused deletion back in its place', async () => {
  const { page, titles } = await lessons(async () => ({ success: false }))
  await flushPromises()
  expect(titles()).toEqual(['甲', '乙'])
  expect(page.get('.loadmore').text()).toContain('2 / 21')
})
