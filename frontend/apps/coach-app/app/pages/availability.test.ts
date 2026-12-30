import { flushPromises, mount } from '@vue/test-utils'
import { computed, onMounted, ref, watch } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import Hours from './availability.vue'
import Student from './students/[id].vue'

const home = { id: 'a', name: '主店' }
const other = { id: 'b', name: '乙店' }
const period = { dayOfWeek: 3, startTime: '09:00', endTime: '10:00' }
const fetch = vi.fn()
afterEach(() => { vi.unstubAllGlobals(); fetch.mockReset() })

function setup(branches = [home], branch = home) {
  for (const [key, fn] of Object.entries({ ref, computed, watch, onMounted })) vi.stubGlobal(key, fn)
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useCoachAuth', () => ({ getAuthHeader: () => ({}) }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  vi.stubGlobal('useSessionFetch', () => fetch)
  fetch.mockImplementation(async (url: string) => ({ data: url.endsWith('/slots')
    ? [{ date: '2030-01-01', startTime: '09:00', branchId: branch.id, branchName: branch.name }]
    : { weekly: [{ ...period, branchId: branch.id, branchName: branch.name }], branches, timeOff: [] } }))
}

it.each([home, other])('saves the original branch with one eligible branch and a slot at $name', async branch => {
  setup([home], branch)
  const page = mount(Hours)
  await flushPromises()
  expect(page.find('[aria-label="星期三分店"]').exists()).toBe(branch === other)
  if (branch === other) expect(page.text()).toContain('乙店（已不可授課）')
  await page.get('form').trigger('submit')
  expect(fetch).toHaveBeenLastCalledWith('/api/coach/pt/availability', expect.objectContaining({
    method: 'PUT', body: { weekly: [{ ...period, branchId: branch.id }] },
  }))
})

it('defaults new hours to the main branch and keeps edits on refresh errors', async () => {
  setup([home, other])
  const page = mount(Hours)
  await flushPromises()
  await page.get('[aria-label="星期三分店"]').setValue(other.id)
  await page.get('fieldset button').trigger('click')
  expect(page.get<HTMLSelectElement>('[aria-label="星期日分店"]').element.value).toBe(home.id)
  fetch.mockRejectedValueOnce({ data: { error: '請重新整理後再儲存' } })
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(page.get('[role="alert"]').text()).toBe('請重新整理後再儲存')
  expect(page.get<HTMLSelectElement>('[aria-label="星期三分店"]').element.value).toBe(other.id)
})

it.each([true, false])('books the slot branch, with an override only for multiple branches (%s)', async multi => {
  const branch = multi ? other : home
  setup(multi ? [home, other] : [home], branch)
  vi.stubGlobal('useRoute', () => ({ params: { id: 'm' } }))
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useStudents', () => ({ detailError: ref(null), getStudent: async () => ({
    id: 'm', full_name: '學員', join_date: '2026-01-01', assigned_at: '2026-01-02', contracts: [], goals: [], measurements: [],
  }) }))
  const page = mount(Student)
  await flushPromises()
  await page.get('.pt-book input').setValue('2030-01-01')
  await flushPromises()
  expect(page.text()).toContain('09:00 · ' + branch.name)
  await page.get('.pt-book select').setValue('09:00')
  const picker = page.find<HTMLSelectElement>('[aria-label="上課分店"]')
  expect(picker.exists()).toBe(multi)
  if (multi) {
    expect(picker.element.value).toBe(other.id)
    await picker.setValue(home.id)
  }
  await page.get('.pt-book form').trigger('submit')
  expect(fetch).toHaveBeenCalledWith('/api/coach/pt/sessions', expect.objectContaining({
    body: { memberId: 'm', sessionDate: '2030-01-01', startTime: '09:00', branchId: home.id },
  }))
})

it('offers a class pack past its refund deadline', async () => {
  setup()
  const pack = { id: 'pack', status: 'ACTIVE', plan_type: 'COUNT_BASED', plan_name: '十堂', contract_no: 'P1', start_date: '2026-01-01', end_date: '2026-03-12', remaining_counts: 3 }
  vi.stubGlobal('useRoute', () => ({ params: { id: 'm' } }))
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useStudents', () => ({ detailError: ref(null), getStudent: async () => ({
    id: 'm', full_name: '學員', join_date: '2026-01-01', assigned_at: '2026-01-02', contracts: [pack], goals: [], measurements: [],
  }) }))
  const page = mount(Student)
  await flushPromises()
  await page.get('.pt-book input').setValue('2030-01-01')
  await flushPromises()
  expect(page.get('.pt-book').text()).toContain('P1 · 剩 3 堂')
})

it('limits partners to the remaining seats and sends only the selected students', async () => {
  setup()
  const lead = { id: 'm', full_name: '小安', join_date: '2026-01-01', assigned_at: '2026-01-02', contracts: [], goals: [], measurements: [] }
  const students = ref([lead, { id: 'b', full_name: '小美' }, { id: 'c', full_name: '小華' }])
  vi.stubGlobal('useRoute', () => ({ params: { id: 'm' } }))
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useStudents', () => ({ detailError: ref(null), getStudent: async () => lead, students, fetchStudents: vi.fn() }))
  const page = mount(Student)
  await flushPromises()
  await page.get('.pt-book input').setValue('2030-01-01')
  await flushPromises()
  await page.get('.pt-book select').setValue('09:00')
  const size = page.get('[aria-label="上課人數"]')
  await size.setValue('2')
  expect(page.get('.pt-partners').text()).not.toContain('小安')
  expect(page.get('.pt-partners').text()).toContain('目前 1／2 人')
  const [first, second] = page.findAll<HTMLInputElement>('.pt-partners input[type="checkbox"]')
  await first!.setValue(true)
  expect(second!.element.disabled).toBe(true)
  await size.setValue('3')
  expect(second!.element.disabled).toBe(false)
  await second!.setValue(true)
  await size.setValue('2')
  expect(second!.element.checked).toBe(false)
  await page.get('.pt-book form').trigger('submit')
  expect(fetch).toHaveBeenCalledWith('/api/coach/pt/sessions', expect.objectContaining({
    body: { memberId: 'm', sessionDate: '2030-01-01', startTime: '09:00', branchId: home.id, groupSize: 2, partnerIds: ['b'] },
  }))
})
