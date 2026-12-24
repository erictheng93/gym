/**
 * Tests for coach-app debounce utilities
 */
import { describe, it, expect, vi } from 'vitest'
import { deduplicateRequest } from './debounce'

describe('debounce', () => {
  describe('deduplicateRequest', () => {
    it('should only call request function once for concurrent requests', async () => {
      let callCount = 0
      const requestFn = vi.fn(() => {
        callCount++
        return Promise.resolve(`result-${callCount}`)
      })

      const promise1 = deduplicateRequest('key1', requestFn)
      const promise2 = deduplicateRequest('key1', requestFn)

      const [res1, res2] = await Promise.all([promise1, promise2])

      expect(callCount).toBe(1)
      expect(res1).toBe('result-1')
      expect(res2).toBe('result-1')
    })

    it('should allow subsequent requests after completion', async () => {
      let callCount = 0
      const requestFn = vi.fn(() => {
        callCount++
        return Promise.resolve(`result-${callCount}`)
      })

      await deduplicateRequest('key2', requestFn)
      await deduplicateRequest('key2', requestFn)

      expect(callCount).toBe(2)
    })

    it('should clean up after request fails', async () => {
      const requestFn = vi.fn().mockRejectedValueOnce(new Error('first error')).mockResolvedValue('success')

      await expect(deduplicateRequest('key3', requestFn)).rejects.toThrow('first error')
      expect(await deduplicateRequest('key3', requestFn)).toBe('success')
    })
  })
})
