import { flushPromises, mount } from '@vue/test-utils'
import { computed, onMounted, reactive, ref, watch } from 'vue'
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

const bare = () => ({ id: 'm', full_name: '學員', join_date: '2026-01-01', assigned_at: '2026-01-02', contracts: [], goals: [], measurements: [], notes: [] })

async function notesPage(createNote: () => Promise<unknown>) {
  setup()
  vi.stubGlobal('reactive', reactive)
  vi.stubGlobal('useRoute', () => ({ params: { id: 'm' } }))
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useStudents', () => ({ detailError: ref(null), getStudent: async () => bare(), createNote }))
  const page = mount(Student)
  await flushPromises()
  await page.findAll('button').find(b => b.text() === '筆記' && b.classes('qb'))!.trigger('click')
  await page.findAll('.segmented button').find(b => b.text() === '筆記')!.trigger('click')
  await page.get('#note-content').setValue('深蹲進步')
  await page.get('.sheet form').trigger('submit')
  return page
}

it('shows a new note at once and keeps it when the server confirms', async () => {
  let finish!: (v: unknown) => void
  const page = await notesPage(() => new Promise(resolve => { finish = resolve }))
  expect(page.find('.sheet').exists()).toBe(false)
  expect(page.get('.note-text').text()).toBe('深蹲進步')
  finish({ success: true, data: { id: 'n1', content: '深蹲進步', note_type: 'PROGRESS' } })
  await flushPromises()
  expect(page.findAll('.note-text')).toHaveLength(1)
})

it('takes a refused note away and reopens the form with the text', async () => {
  const page = await notesPage(async () => ({ success: false, message: '新增筆記失敗' }))
  await flushPromises()
  expect(page.find('.note-text').exists()).toBe(false)
  expect(page.get<HTMLTextAreaElement>('#note-content').element.value).toBe('深蹲進步')
})

it('keeps the chosen time and contract when a booking is refused and the slot is still free', async () => {
  setup()
  const pack = { id: 'pack', status: 'ACTIVE', plan_type: 'COUNT_BASED', plan_name: '十堂', contract_no: 'P1', start_date: '2026-01-01', end_date: '2026-03-12', remaining_counts: 3 }
  vi.stubGlobal('useRoute', () => ({ params: { id: 'm' } }))
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useStudents', () => ({ detailError: ref(null), getStudent: async () => ({ ...bare(), contracts: [pack] }) }))
  const page = mount(Student)
  await flushPromises()
  await page.get('.pt-book input').setValue('2030-01-01')
  await flushPromises()
  const [time, contract] = [() => page.findAll<HTMLSelectElement>('.pt-book select')[0]!, () => page.findAll<HTMLSelectElement>('.pt-book select').at(-1)!]
  await time().setValue('09:00')
  await contract().setValue('pack')
  fetch.mockRejectedValueOnce({ data: { error: '代訂失敗' } })
  await page.get('.pt-book form').trigger('submit')
  await flushPromises()
  expect(time().element.value).toBe('09:00')
  expect(contract().element.value).toBe('pack')
})

it('removes a day off at once and puts it back in order when refused', async () => {
  setup()
  fetch.mockResolvedValueOnce({ data: { weekly: [], branches: [home], timeOff: ['2030-01-01', '2030-01-02'] } })
  const page = mount(Hours)
  await flushPromises()
  let refuse!: (e: unknown) => void
  fetch.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject }))
  await page.findAll('button').find(b => b.text() === '恢復開放')!.trigger('click')
  expect(page.findAll('time').map(t => t.text())).toEqual(['2030-01-02'])
  refuse(new Error('nope'))
  await flushPromises()
  expect(page.findAll('time').map(t => t.text())).toEqual(['2030-01-01', '2030-01-02'])
})
