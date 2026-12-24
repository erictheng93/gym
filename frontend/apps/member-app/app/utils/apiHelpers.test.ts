/**
 * Unit tests for API Helper Utilities
 */

import { describe, it, expect } from 'vitest'
import { extractErrorMessage } from './apiHelpers'

describe('apiHelpers', () => {
  describe('extractErrorMessage', () => {
    it('should return fallback for null/undefined errors', () => {
      expect(extractErrorMessage(null, 'fallback')).toBe('fallback')
      expect(extractErrorMessage(undefined, 'fallback')).toBe('fallback')
    })

    it('should return string errors directly', () => {
      expect(extractErrorMessage('Custom error', 'fallback')).toBe('Custom error')
    })

    it('should extract message from Error object', () => {
      const error = new Error('Error message')
      expect(extractErrorMessage(error, 'fallback')).toBe('Error message')
    })

    it('should extract message from $fetch error with data.message', () => {
      const fetchError = {
        data: { message: 'API error message' },
      }
      expect(extractErrorMessage(fetchError, 'fallback')).toBe('API error message')
    })

    it('should extract direct message property', () => {
      const error = { message: 'Direct message' }
      expect(extractErrorMessage(error, 'fallback')).toBe('Direct message')
    })

    it('should extract statusMessage (Nuxt error format)', () => {
      const nuxtError = { statusMessage: 'Status message' }
      expect(extractErrorMessage(nuxtError, 'fallback')).toBe('Status message')
    })

    it('should prefer data.message over direct message', () => {
      const error = {
        data: { message: 'Data message' },
        message: 'Direct message',
      }
      expect(extractErrorMessage(error, 'fallback')).toBe('Data message')
    })

    it('reads the Hono response body on a FetchError', () => {
      const error = Object.assign(new Error('HTTP 409'), { data: { error: '名額已滿' } })
      expect(extractErrorMessage(error, 'fallback')).toBe('名額已滿')
    })

    it('uses a friendly fallback for raw validation and HTTP errors', () => {
      const error = Object.assign(new Error('400 Bad Request'), {
        data: { error: { name: 'ZodError', message: 'raw validation details' } },
        statusCode: 400,
      })
      expect(extractErrorMessage(error, '請檢查輸入資料')).toBe('請檢查輸入資料')
    })

    it('should return fallback for empty Error object', () => {
      const error = new Error('')
      expect(extractErrorMessage(error, 'fallback')).toBe('fallback')
    })

    it('should return fallback for unknown object structure', () => {
      const error = { foo: 'bar' }
      expect(extractErrorMessage(error, 'fallback')).toBe('fallback')
    })
  })
})
