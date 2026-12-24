/**
 * Tests for debounce utilities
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

      // Request function should only be called once
      expect(requestFn).toHaveBeenCalledTimes(1)

      const [result1, result2] = await Promise.all([promise1, promise2])

      // Both should return the same result
      expect(result1).toBe('result-1')
      expect(result2).toBe('result-1')
    })

    it('should create new request after previous completes', async () => {
      let callCount = 0
      const requestFn = vi.fn(() => {
        callCount++
        return Promise.resolve(`result-${callCount}`)
      })

      const result1 = await deduplicateRequest('key2', requestFn)
      expect(result1).toBe('result-1')

      const result2 = await deduplicateRequest('key2', requestFn)
      expect(result2).toBe('result-2')

      expect(requestFn).toHaveBeenCalledTimes(2)
    })

    it('should handle different keys separately', async () => {
      const requestFn = vi.fn((key: string) => Promise.resolve(key))

      const promise1 = deduplicateRequest('key-a', () => requestFn('a'))
      const promise2 = deduplicateRequest('key-b', () => requestFn('b'))

      expect(promise1).not.toBe(promise2)

      const [result1, result2] = await Promise.all([promise1, promise2])

      expect(result1).toBe('a')
      expect(result2).toBe('b')
    })

    it('should clean up after request fails', async () => {
      let callCount = 0
      const requestFn = vi.fn(() => {
        callCount++
        if (callCount === 1) {
          return Promise.reject(new Error('first error'))
        }
        return Promise.resolve('success')
      })

      await expect(deduplicateRequest('key3', requestFn)).rejects.toThrow('first error')

      // After failure, should be able to make new request
      const result = await deduplicateRequest('key3', requestFn)
      expect(result).toBe('success')
    })
  })
})
