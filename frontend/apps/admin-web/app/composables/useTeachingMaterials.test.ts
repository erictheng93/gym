import { describe, it, expect, afterEach } from 'vitest'
import { mockFetchInstance, mockHandleError } from '@test/setup'
import { useTeachingMaterials } from './useTeachingMaterials'

const lastCall = () => mockFetchInstance.apiFetch.mock.calls.at(-1)!

describe('useTeachingMaterials', () => {
  afterEach(() => {
    mockFetchInstance.apiFetch.mockReset()
    mockHandleError.mockClear()
  })

  it('loads the public materials list', async () => {
    const rows = [{ id: 'm1', name: '深蹲', is_public: true }]
    mockFetchInstance.apiFetch.mockResolvedValueOnce({ success: true, data: rows })
    const { fetchMaterials, materials, isLoading } = useTeachingMaterials()
    await fetchMaterials()
    expect(lastCall()[0]).toBe('/teaching-materials')
    expect(materials.value).toEqual(rows)
    expect(isLoading.value).toBe(false)
  })

  it('creates, updates and deletes through the staff endpoint', async () => {
    mockFetchInstance.apiFetch.mockResolvedValue({ success: true, data: { id: 'm1' } })
    const { createMaterial, updateMaterial, deleteMaterial } = useTeachingMaterials()
    expect(await createMaterial({ type: 'EXERCISE', category: '力量', name: '深蹲' })).toEqual({ id: 'm1' })
    expect(lastCall()).toEqual(['/teaching-materials', { method: 'POST', body: { type: 'EXERCISE', category: '力量', name: '深蹲' } }])
    expect(await updateMaterial('m1', { name: '深蹲 2', video_url: null })).toBe(true)
    expect(lastCall()).toEqual(['/teaching-materials/m1', { method: 'PATCH', body: { name: '深蹲 2', video_url: null } }])
    expect(await deleteMaterial('m1')).toBe(true)
    expect(lastCall()).toEqual(['/teaching-materials/m1', { method: 'DELETE' }])
  })

  it('shows the backend reason and reports failure', async () => {
    mockFetchInstance.apiFetch.mockRejectedValue(new Error('找不到教學資源'))
    const { getMaterial, createMaterial, updateMaterial, deleteMaterial, fetchMaterials, materials } = useTeachingMaterials()
    expect(await createMaterial({ type: 'EXERCISE', category: '力量', name: '深蹲' })).toBeNull()
    expect(await updateMaterial('m1', { name: 'x' })).toBe(false)
    expect(await getMaterial('m1')).toBeNull()
    expect(await deleteMaterial('m1')).toBe(false)
    await fetchMaterials()
    expect(materials.value).toEqual([])
    expect(mockHandleError).toHaveBeenCalledTimes(5)
    for (const [, options] of mockHandleError.mock.calls) expect(options.customMessage).toBe('找不到教學資源')
  })
})
