import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { onMounted } from 'vue'
import New from './new.vue'
import ExerciseForm from '../../../components/ExerciseForm.vue'

afterEach(() => vi.unstubAllGlobals())

const existing = {
  id: 'w1', date: '2026-12-01', duration: 60, calories: 300, notes: '舊備註',
  exercises: [{ name: '深蹲', sets: 3 }, { name: '臥推', sets: 4 }],
}

function setup(getWorkout = vi.fn().mockResolvedValue(existing), query: Record<string, string> = { edit: 'w1' }) {
  const createWorkout = vi.fn()
  const updateWorkout = vi.fn().mockResolvedValue({ success: true, message: '' })
  const replace = vi.fn()
  const error = vi.fn()
  vi.stubGlobal('onMounted', onMounted)
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRoute', () => ({ query }))
  vi.stubGlobal('useRouter', () => ({ replace }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error }))
  vi.stubGlobal('useWorkouts', () => ({ createWorkout, updateWorkout, getWorkout }))
  const wrapper = mount(New, { global: { components: { ExerciseForm }, stubs: { NuxtLink: true } } })
  return { wrapper, createWorkout, updateWorkout, getWorkout, replace, error }
}

it('prefills and updates, never creates, clearing emptied optional fields', async () => {
  const { wrapper, createWorkout, updateWorkout, replace } = setup()
  await flushPromises()
  expect(wrapper.get('h1').text()).toBe('編輯紀錄')
  expect(wrapper.get<HTMLInputElement>('#duration').element.value).toBe('60')
  expect(wrapper.get<HTMLTextAreaElement>('#notes').element.value).toBe('舊備註')

  await wrapper.get('#calories').setValue('')
  await wrapper.get('#notes').setValue('')
  // Removing the first item must leave the second one on screen
  await wrapper.get('.ex__rm').trigger('click')
  expect(wrapper.get<HTMLInputElement>('.ex input[type="text"]').element.value).toBe('臥推')
  await wrapper.get('.ex input[type="number"]').setValue('')
  await wrapper.get('form').trigger('submit')
  await flushPromises()

  expect(createWorkout).not.toHaveBeenCalled()
  expect(updateWorkout).toHaveBeenCalledWith('w1', {
    date: '2026-12-01', duration: 60, calories: null, notes: '', exercises: [{ name: '臥推' }],
  })
  expect(replace).toHaveBeenCalledWith('/fitness/workouts/w1')
})

it('clears a saved duration', async () => {
  const { wrapper, updateWorkout } = setup()
  await flushPromises()
  await wrapper.get('#duration').setValue('')
  await wrapper.get('form').trigger('submit')
  expect(updateWorkout).toHaveBeenCalledWith('w1', expect.objectContaining({ duration: null }))
})

it('shows a retry instead of a blank form when loading fails', async () => {
  const getWorkout = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(existing)
  const { wrapper, createWorkout } = setup(getWorkout)
  await flushPromises()
  expect(wrapper.find('form').exists()).toBe(false)
  await wrapper.get('[role="alert"] button').trigger('click')
  await flushPromises()
  expect(wrapper.get<HTMLInputElement>('#duration').element.value).toBe('60')
  expect(createWorkout).not.toHaveBeenCalled()
})
