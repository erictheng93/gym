import { flushPromises, mount } from '@vue/test-utils'
import { computed, reactive, ref, watch } from 'vue'
import { beforeEach, expect, it, vi } from 'vitest'
import LessonRecord from './LessonRecord.vue'

const session = { id: 's1', memberName: '小安', sessionDate: '2030-01-01', startTime: '09:00:00' }
const saved = { warmup: '跑步', main: { text: '深蹲', sets: 5 }, cooldown: null, member_condition: '膝蓋微痛', coach_notes: null, next_plan: null }
const fetch = vi.fn(), success = vi.fn()
let leave: () => boolean

beforeEach(() => {
  fetch.mockReset().mockResolvedValue({ data: saved })
  success.mockReset()
  for (const [key, value] of Object.entries({ computed, reactive, ref, watch })) vi.stubGlobal(key, value)
  vi.stubGlobal('onBeforeRouteLeave', (guard: () => boolean) => { leave = guard })
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { apiBaseUrl: '' } }))
  vi.stubGlobal('useCoachAuth', () => ({ getAuthHeader: () => ({}) }))
  vi.stubGlobal('useSessionFetch', () => fetch)
  vi.stubGlobal('useToast', () => ({ success, error: vi.fn() }))
})

async function open() {
  const AppModal = { props: ['modelValue', 'title'], emits: ['update:modelValue'],
    template: '<div v-if="modelValue"><h2>{{ title }}</h2><button class="x" @click="$emit(\'update:modelValue\', false)">關閉</button><slot /></div>' }
  const wrapper = mount(LessonRecord, { attachTo: document.body, props: { session: session as never }, global: { stubs: { AppModal } } })
  await flushPromises()
  const field = (label: string) => wrapper.findAll('label').find(l => l.text().startsWith(label))!.get('textarea')
  const button = (text: string) => wrapper.findAll('button').find(b => b.text() === text)
  return { wrapper, field, button }
}

it('loads the record of one student and saves only what changed', async () => {
  const { wrapper, field } = await open()
  expect(wrapper.get('h2').text()).toContain('小安')
  expect(field('主要內容').element.value).toBe('深蹲')
  expect(field('當日狀況').element.value).toBe('膝蓋微痛')
  await field('主要內容').setValue('硬舉')
  await field('當日狀況').setValue('')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(fetch).toHaveBeenLastCalledWith('/api/coach/pt/sessions/s1/record', expect.objectContaining({ method: 'PUT',
    body: { main: { text: '硬舉', sets: 5 }, member_condition: '' } }))
  expect(success).toHaveBeenCalled()
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('asks before throwing away unsaved text, by closing or by leaving the page', async () => {
  const { wrapper, field, button } = await open()
  expect(leave()).toBe(true)
  await field('教練筆記').setValue('注意膝蓋')
  await wrapper.get('.x').trigger('click')
  expect(wrapper.emitted('close')).toBeUndefined()
  // The question sits below six fields: focus brings it into view on a phone.
  expect(document.activeElement?.textContent).toBe('繼續編輯')
  await button('繼續編輯')!.trigger('click')
  expect(field('教練筆記').element.value).toBe('注意膝蓋')
  expect(leave()).toBe(false)
  await flushPromises()
  await button('放棄變更')!.trigger('click')
  expect(wrapper.emitted('close')).toHaveLength(1)
  expect(leave()).toBe(true)
})

it('closes at once when nothing was typed', async () => {
  const { wrapper } = await open()
  await wrapper.get('.x').trigger('click')
  expect(wrapper.emitted('close')).toHaveLength(1)
})

it('keeps the text and says why when saving fails', async () => {
  const { wrapper, field } = await open()
  await field('教練筆記').setValue('注意膝蓋')
  fetch.mockRejectedValueOnce(Object.assign(new Error('x'), { data: { error: '已取消或未到的課不能寫執課紀錄' } }))
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toContain('已取消或未到')
  expect(field('教練筆記').element.value).toBe('注意膝蓋')
  expect(wrapper.emitted('close')).toBeUndefined()
})

it('offers no empty form when the saved record cannot be loaded', async () => {
  fetch.mockRejectedValueOnce(new Error('offline'))
  const { wrapper, button } = await open()
  expect(wrapper.find('form').exists()).toBe(false)
  await button('重試')!.trigger('click')
  await flushPromises()
  expect(wrapper.find('form').exists()).toBe(true)
})

it('ignores a slow first answer after the same record was closed and opened again', async () => {
  let late!: (value: unknown) => void
  fetch.mockReturnValueOnce(new Promise(resolve => { late = resolve }))
  const { wrapper, field } = await open()
  await wrapper.setProps({ session: null })
  await wrapper.setProps({ session: session as never })
  await flushPromises()
  await field('教練筆記').setValue('注意膝蓋')
  late({ data: saved })
  await flushPromises()
  expect(field('教練筆記').element.value).toBe('注意膝蓋')
})
