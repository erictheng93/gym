/**
 * Vitest Global Setup
 * 为所有测试提供 Nuxt 运行时环境的 mocks
 */

import { vi, beforeEach } from 'vitest'
import * as Vue from 'vue'
import { Storage } from 'happy-dom'

// Mock useErrorHandler module - MUST be before other imports
export const mockHandleError = vi.fn()
export const mockErrorHandlerInstance = {
  handleError: mockHandleError,
  withErrorHandling: vi.fn(),
  createErrorBoundary: vi.fn(),
  parseError: vi.fn()
}

vi.mock('~/composables/core/useErrorHandler', () => ({
  useErrorHandler: () => mockErrorHandlerInstance
}))

// Mock useFetch module
export const mockFetchInstance = {
  apiFetch: vi.fn(),
  readItems: vi.fn().mockResolvedValue({ data: [], total: 0 }),
  readItem: vi.fn().mockResolvedValue(null),
  createItem: vi.fn().mockResolvedValue(null),
  updateItem: vi.fn().mockResolvedValue(null),
  deleteItem: vi.fn().mockResolvedValue(true)
}

vi.mock('~/composables/core/useFetch', async () => ({
  ApiError: (await import('./packages/shared/composables/useFetch')).ApiError,
  useFetch: () => mockFetchInstance
}))

import {
  useFormValidation,
  required,
  email,
  phone,
  pattern,
  minLength,
  maxLength,
  min,
  max,
  between,
  positive,
  dateNotFuture,
  dateNotPast,
  dateRange,
  phoneLength,
  arrayLength,
  taiwanId,
  taxId
} from './packages/ui/composables/useFormValidation'

// Make Vue composition API globally available (for Nuxt auto-imports)
for (const [name, value] of Object.entries(Vue)) {
  if (!(name in globalThis)) Reflect.set(globalThis, name, value)
}

// Make form validation composables globally available
Object.assign(globalThis, {
  useFormValidation,
  required,
  email,
  phone,
  pattern,
  minLength,
  maxLength,
  min,
  max,
  between,
  positive,
  dateNotFuture,
  dateNotPast,
  dateRange,
  phoneLength,
  arrayLength,
  taiwanId,
  taxId
})

// 创建全局状态存储
if (!globalThis.localStorage) vi.stubGlobal('localStorage', new Storage())
const globalStateStore = new Map<string, any>()

// Mock Nuxt's useState with a real Vue ref so computed/watch react to state changes
export const mockUseState = <T>(key: string, init?: () => T): Vue.Ref<T> => {
  if (!globalStateStore.has(key)) {
    globalStateStore.set(key, Vue.ref(init ? init() : (undefined as T)))
  }
  return globalStateStore.get(key) as Vue.Ref<T>
}

// Mock navigateTo & reloadNuxtApp
export const mockNavigateTo = vi.fn().mockResolvedValue(undefined)
export const mockReloadNuxtApp = vi.fn()

// Mock useRuntimeConfig
export const mockRuntimeConfig = {
  public: {
    apiBaseUrl: 'http://localhost:8056'
  }
}

// Mock global fetch for useAuthV2
export const mockGlobalFetch = vi.fn().mockResolvedValue({
  ok: true,
  json: () => Promise.resolve({ success: true, data: null })
})

// Mock defineNuxtRouteMiddleware
export const mockDefineNuxtRouteMiddleware = (middleware: any) => middleware

// Mock useAuth (global) - for useHR tests
export const mockAuthUser = mockUseState<{ id: string } | null>('auth-user', () => ({ id: 'user-1' }))
export const mockAuthInstance = {
  user: mockAuthUser,
  currentEmployee: mockUseState('current-employee', () => null),
  isAuthenticated: Vue.computed(() => !!mockAuthUser.value),
  isLoading: mockUseState('auth-loading', () => false),
  login: vi.fn(),
  logout: vi.fn(),
  fetchUser: vi.fn(),
  checkAuth: vi.fn()
}

function resetStateStore(defaultAuthUser: { id: string } | null) {
  globalStateStore.clear()
  mockAuthUser.value = defaultAuthUser
  mockAuthInstance.currentEmployee.value = null
  mockAuthInstance.isLoading.value = false
  globalStateStore.set('auth-user', mockAuthUser)
  globalStateStore.set('current-employee', mockAuthInstance.currentEmployee)
  globalStateStore.set('auth-loading', mockAuthInstance.isLoading)
}

export const mockUseSessionFetch = () => async (...args: Parameters<typeof $fetch>) => $fetch(...args)
export const mockClearNuxtState = () => resetStateStore(null)

// Mock useToast (global)
export const mockToast = {
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn()
}

// useErrorHandler is mocked via vi.mock() at the top of this file

// 在全局作用域设置 Nuxt auto-import mocks（Vue 的 computed/watch/onMounted 保留真實實作）
// 使用 Object.assign 而非 vi.stubGlobal，避免測試中呼叫 vi.unstubAllGlobals() 時把共用基礎 mock 一併移除
// ponytail: untyped on purpose; Nuxt's generated auto-import types already declare these globals.
Object.assign(globalThis, {
  useState: mockUseState,
  useSessionFetch: mockUseSessionFetch,
  clearNuxtState: mockClearNuxtState,
  navigateTo: mockNavigateTo,
  reloadNuxtApp: mockReloadNuxtApp,
  defineNuxtRouteMiddleware: mockDefineNuxtRouteMiddleware,
  tryUseNuxtApp: () => null,
  useRuntimeConfig: vi.fn(() => mockRuntimeConfig),
  useAuth: vi.fn(() => mockAuthInstance),
  useToast: vi.fn(() => mockToast),
  useErrorHandler: vi.fn(() => mockErrorHandlerInstance),
  fetch: mockGlobalFetch,
})

// 清理函数
export function clearGlobalMocks() {
  resetStateStore({ id: 'user-1' })
  mockNavigateTo.mockClear()
  mockReloadNuxtApp.mockClear()
  // Reset useFetch mocks (mockReset clears unconsumed mockResolvedValueOnce queues too)
  mockFetchInstance.apiFetch.mockReset()
  mockFetchInstance.readItems.mockReset().mockResolvedValue({ data: [], total: 0 })
  mockFetchInstance.readItem.mockReset().mockResolvedValue(null)
  mockFetchInstance.createItem.mockReset().mockResolvedValue(null)
  mockFetchInstance.updateItem.mockReset().mockResolvedValue(null)
  mockFetchInstance.deleteItem.mockReset().mockResolvedValue(true)
  mockAuthInstance.login.mockClear()
  mockAuthInstance.logout.mockClear()
  mockAuthInstance.fetchUser.mockClear()
  mockAuthInstance.checkAuth.mockClear()
  mockToast.success.mockClear()
  mockToast.error.mockClear()
  mockToast.warning.mockClear()
  mockToast.info.mockClear()
  mockHandleError.mockClear()
  // Reset fetch mock
  mockGlobalFetch.mockClear().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ success: true, data: null })
  })
}

// 在每个测试前清理
beforeEach(() => {
  clearGlobalMocks()
  vi.clearAllMocks()
})
