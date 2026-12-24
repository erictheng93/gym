/**
 * ClassForm: picking 未分類 (deselecting the category) on edit must send category: null,
 * otherwise PATCH /api/classes/:id keeps the old category.
 */

import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { computed, onMounted, ref } from 'vue'
import ClassForm from './ClassForm.vue'
import FormField from '../../../../../packages/ui/components/form/FormField.vue'
import FormInput from '../../../../../packages/ui/components/form/FormInput.vue'
import FormSelect from '../../../../../packages/ui/components/form/FormSelect.vue'
import FormTextarea from '../../../../../packages/ui/components/form/FormTextarea.vue'
import type { ApiClass } from '~/composables/useClasses'

vi.stubGlobal('computed', computed)
vi.stubGlobal('onMounted', onMounted)
vi.stubGlobal('useBranches', () => ({
  branches: ref([{ id: 'b0000000-0000-4000-8000-000000000001', name: '信義店' }]),
  fetchBranches: vi.fn().mockResolvedValue([])
}))
vi.stubGlobal('useEmployees', () => ({ fetchAllEmployees: vi.fn().mockResolvedValue([]) }))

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
