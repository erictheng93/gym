/**
 * ClassForm: picking 未分類 (deselecting the category) on edit must send category: null,
 * otherwise PATCH /api/classes/:id keeps the old category.
 */

import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { computed, onMounted, ref, watch } from 'vue'
import ClassForm from './ClassForm.vue'
import FormField from '../../../../../packages/ui/components/form/FormField.vue'
import FormInput from '../../../../../packages/ui/components/form/FormInput.vue'
import FormSelect from '../../../../../packages/ui/components/form/FormSelect.vue'
import FormTextarea from '../../../../../packages/ui/components/form/FormTextarea.vue'
import type { ApiClass } from '~/composables/useClasses'

vi.stubGlobal('computed', computed)
vi.stubGlobal('onMounted', onMounted)
vi.stubGlobal('useBranches', () => ({
  branches: ref([{ id: 'b0000000-0000-4000-8000-000000000001', name: '信義店' }, { id: 'b2', name: '乙店' }]),
  fetchBranches: vi.fn().mockResolvedValue([])
}))
vi.stubGlobal('watch', watch)
const fetchInstructors = vi.fn().mockResolvedValue([])
vi.stubGlobal('useClasses', () => ({ fetchInstructors }))

const initial = {
  id: 'cls-1',
  name: '流動瑜珈',
  description: null,
  durationMinutes: 60,
  maxCapacity: 20,
  instructorId: null,
  branchId: 'b0000000-0000-4000-8000-000000000001',
  category: 'YOGA',
  difficultyLevel: 'BEGINNER',
  imageUrl: null,
  requiresCount: true,
  countDeduction: 1
} as unknown as ApiClass

const mountForm = (props: { initial?: ApiClass | null }) => mount(ClassForm, {
  props: { ...props, submitLabel: '儲存', cancelTo: '/classes' },
  global: {
    components: { FormField, FormInput, FormSelect, FormTextarea },
    stubs: { NuxtLink: true }
  }
})

const categoryButton = (wrapper: ReturnType<typeof mountForm>, pressed: boolean) =>
  wrapper.findAll('.picker button').find(b => b.attributes('aria-pressed') === String(pressed))!

it('saves 報名後不可取消 as switched on', async () => {
  const wrapper = mountForm({ initial })
  await flushPromises()
  await wrapper.get('[role="switch"]').trigger('click')
  await wrapper.find('form').trigger('submit')
  expect(wrapper.emitted('submit')?.[0]?.[0]).toHaveProperty('nonCancellable', true)
})

describe('ClassForm category', () => {
  it('sends category: null on edit when the selected category is cleared (未分類)', async () => {
    const wrapper = mountForm({ initial })
    await flushPromises()

    await categoryButton(wrapper, true).trigger('click') // deselect 瑜珈
    await wrapper.find('form').trigger('submit')

    const input = wrapper.emitted('submit')?.[0]?.[0]
    expect(input).toHaveProperty('category', null)
  })

  it('omits the category on create when none is picked', async () => {
    const wrapper = mountForm({})
    await flushPromises()

    await wrapper.find('input').setValue('新課程')
    await wrapper.find('select').setValue(initial.branchId)
    await wrapper.find('form').trigger('submit')

    const input = wrapper.emitted('submit')?.[0]?.[0]
    expect(input).toHaveProperty('name', '新課程')
    expect(input).not.toHaveProperty('category')
  })
})

it('keeps an unavailable instructor for edits without reassignment', async () => {
  const page = mountForm({ initial: { ...initial, instructorId: 'a', instructor: { id: 'a', fullName: '林教練' } } })
  await flushPromises()
  expect(page.text()).toContain('林教練（已不可在本店授課）')
  await page.get('form').trigger('submit')
  expect(page.emitted('submit')?.[0]?.[0]).toHaveProperty('instructorId', 'a')
})

it('clears the coach on branch change and ignores a slow previous directory', async () => {
  const slow = Promise.withResolvers<unknown[]>()
  fetchInstructors.mockReturnValueOnce(slow.promise).mockResolvedValueOnce([{ id: 'b', fullName: '乙教練' }])
  const page = mountForm({ initial: { ...initial, instructorId: 'a' } })
  await flushPromises()
  await page.get('select').setValue('b2')
  await flushPromises()
  slow.resolve([{ id: 'a', fullName: '甲教練' }])
  await flushPromises()
  expect(fetchInstructors.mock.calls.at(-1)?.[0]).toBe('b2')
  expect(page.text()).toContain('乙教練')
  expect(page.text()).not.toContain('甲教練')
  await page.get('form').trigger('submit')
  expect(page.emitted('submit')?.[0]?.[0]).toHaveProperty('instructorId', null)
})

it('does not claim a coach lost eligibility when the directory failed', async () => {
  fetchInstructors.mockImplementationOnce(async (_id, onFailure) => { onFailure?.(); return [] })
  const page = mountForm({ initial: { ...initial, instructorId: 'a', instructor: { id: 'a', fullName: '林教練' } } })
  await flushPromises()
  expect(page.text()).toContain('林教練')
  expect(page.text()).not.toContain('已不可在本店授課')
  await page.get('form').trigger('submit')
  expect(page.emitted('submit')?.[0]?.[0]).toHaveProperty('instructorId', 'a')
})
