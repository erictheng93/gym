import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { onMounted, ref } from 'vue'
import Detail from './[id]/index.vue'
import New from './new.vue'

afterEach(() => vi.unstubAllGlobals())

it.each([true, false])('marks public materials and hides editing on them (public: %s)', async isPublic => {
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('onMounted', onMounted)
  vi.stubGlobal('definePageMeta', () => {})
  vi.stubGlobal('useRoute', () => ({ params: { id: 'm1' } }))
  vi.stubGlobal('useRouter', () => ({ push: vi.fn(), back: vi.fn() }))
  vi.stubGlobal('useTeachingMaterials', () => ({
    detailError: ref(null),
    getMaterial: async () => ({ id: 'm1', type: 'EXERCISE', category: '力量', name: '深蹲', is_public: isPublic, created_at: '2026-12-01' }),
  }))
  const wrapper = mount(Detail)
  await flushPromises()
  expect(wrapper.text().includes('公用')).toBe(isPublic)
  expect(wrapper.find('button[aria-label="編輯資源"]').exists()).toBe(!isPublic)
  wrapper.unmount()
})

it('asks for the category the backend requires before saving a material', async () => {
  const createMaterial = vi.fn().mockResolvedValue({ success: true })
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('definePageMeta', () => {})
  vi.stubGlobal('useRouter', () => ({ push: vi.fn(), back: vi.fn() }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  vi.stubGlobal('useTeachingMaterials', () => ({ createMaterial }))
  const wrapper = mount(New)
  const save = wrapper.get<HTMLButtonElement>('button[type="submit"]')
  await wrapper.get('#n-n').setValue('深蹲')
  await wrapper.get('#n-c').setValue('  ')
  expect(save.element.disabled).toBe(true)
  await wrapper.get('#n-c').setValue('下肢訓練')
  expect(save.element.disabled).toBe(false)
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(createMaterial).toHaveBeenCalledWith(expect.objectContaining({ name: '深蹲', category: '下肢訓練' }))
  wrapper.unmount()
})
