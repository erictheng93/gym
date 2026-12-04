/**
 * ClassForm: picking 未分類 (deselecting the category) on edit must send category: null,
 * otherwise PATCH /api/classes/:id keeps the old category.
 */

import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { onMounted, ref } from 'vue'
import ClassForm from './ClassForm.vue'
import type { ApiClass } from '~/composables/useClasses'

vi.stubGlobal('onMounted', onMounted)
vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn().mockResolvedValue([]) }))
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
    stubs: {
      FormField: { template: '<div><slot /></div>' },
      FormInput: true,
      FormSelect: true,
      FormTextarea: true,
      NuxtLink: true
    }
  }
})

const categoryButton = (wrapper: ReturnType<typeof mountForm>, pressed: boolean) =>
  wrapper.findAll('.picker button').find(b => b.attributes('aria-pressed') === String(pressed))!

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

    // required fields are filled through the form state (the inputs are stubbed)
    const vm = wrapper.vm as unknown as { form: { name: string; branchId: string } }
    vm.form.name = '新課程'
    vm.form.branchId = initial.branchId
    await wrapper.find('form').trigger('submit')

    const input = wrapper.emitted('submit')?.[0]?.[0]
    expect(input).not.toHaveProperty('category')
  })
})
