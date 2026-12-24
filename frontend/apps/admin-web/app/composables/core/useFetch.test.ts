/**
 * useFetch.test.ts
 * Tests for the API fetch utility composable
 *
 * Note: This test needs to unmock useFetch since vitest.setup.ts mocks it globally
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockReloadNuxtApp } from '@test/setup'
import { loadSession, saveSession } from '~/utils/session-storage'

// Unmock useFetch to test the actual implementation
vi.unmock('~/composables/core/useFetch')

// Create mock for native fetch
const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

// Import after unmock and stubbing
import { useFetch, ApiError } from './useFetch'

describe('useFetch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFetch.mockReset()
  })

  it('clears cached staff auth and redirects on a 401', async () => {
    saveSession({ id: 'admin', email: 'admin@example.test', role: 'admin', employeeId: null, tenantId: null }, null)
    const state = useState<unknown>('auth_user')
    state.value = { id: 'admin' }
    mockFetch.mockResolvedValueOnce(Response.json({ error: '未授權' }, { status: 401 }))
    const previous = Reflect.get(globalThis, 'tryUseNuxtApp')
    const runWithContext = <T>(fn: () => T) => fn()
    Object.assign(globalThis, { tryUseNuxtApp: () => ({ runWithContext }) })
    try {
      await expect(useFetch().apiFetch('/members')).rejects.toMatchObject({ status: 401 })
      expect(loadSession()).toBeNull()
      expect(state.value).toBeNull()
      expect(mockReloadNuxtApp).toHaveBeenCalledExactlyOnceWith({ path: '/login', force: true })
    } finally {
      Object.assign(globalThis, { tryUseNuxtApp: previous })
    }
  })

  it('keeps the session on a non-401 error (403)', async () => {
    saveSession({ id: 'admin', email: 'admin@example.test', role: 'admin', employeeId: null, tenantId: null }, null)
    mockFetch.mockResolvedValueOnce(Response.json({ error: '權限不足' }, { status: 403 }))
    const previous = Reflect.get(globalThis, 'tryUseNuxtApp')
    Object.assign(globalThis, { tryUseNuxtApp: () => ({ runWithContext: <T>(fn: () => T) => fn() }) })
    try {
      await expect(useFetch().apiFetch('/members')).rejects.toMatchObject({ status: 403 })
      expect(loadSession()).not.toBeNull()
      expect(mockReloadNuxtApp).not.toHaveBeenCalled()
    } finally {
      Object.assign(globalThis, { tryUseNuxtApp: previous })
    }
  })

  describe('apiFetch - 基本請求', () => {
    it('應該構建正確的 URL', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: {} })
      })

      const { apiFetch } = useFetch()
      await apiFetch('/members')

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/members',
        expect.any(Object)
      )
    })

    it('應該使用 GET 方法作為預設', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: {} })
      })

      const { apiFetch } = useFetch()
      await apiFetch('/test')

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ method: 'GET' })
      )
    })

    it('應該在 GET 請求省略 Content-Type 以避免多餘 CORS preflight，於有 body 的請求才附帶', async () => {
      mockFetch
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ success: true }) })
        .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ success: true }) })

      const { apiFetch } = useFetch()
      await apiFetch('/test')
      await apiFetch('/test', { method: 'POST', body: { ok: true } })

      expect(mockFetch.mock.calls[0]![1]).toEqual(
        expect.objectContaining({ method: 'GET', credentials: 'include' })
      )
      expect(mockFetch.mock.calls[0]![1].headers).toBeUndefined()
      expect(mockFetch.mock.calls[1]![1]).toEqual(
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include'
        })
      )
    })

    it('應該處理查詢參數', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true })
      })

      const { apiFetch } = useFetch()
      await apiFetch('/members', {
        params: { page: 1, limit: 20, search: 'test' }
      })

      const calledUrl = mockFetch.mock.calls[0]![0] as string
      expect(calledUrl).toContain('page=1')
      expect(calledUrl).toContain('limit=20')
      expect(calledUrl).toContain('search=test')
    })

    it('應該忽略 undefined 和空字串的查詢參數', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true })
      })

      const { apiFetch } = useFetch()
      await apiFetch('/members', {
        params: { page: 1, limit: undefined, search: '' }
      })

      const calledUrl = mockFetch.mock.calls[0]![0] as string
      expect(calledUrl).toContain('page=1')
      expect(calledUrl).not.toContain('limit')
      expect(calledUrl).not.toContain('search')
    })

    it('應該處理 boolean 查詢參數', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true })
      })

      const { apiFetch } = useFetch()
      await apiFetch('/members', {
        params: { active: true }
      })

      const calledUrl = mockFetch.mock.calls[0]![0] as string
      expect(calledUrl).toContain('active=true')
    })
  })

  describe('apiFetch - Body 處理', () => {
    it('應該在 POST 請求中序列化 body', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true })
      })

      const { apiFetch } = useFetch()
      const body = { name: 'Test', email: 'test@example.com' }
      await apiFetch('/members', { method: 'POST', body })

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify(body)
        })
      )
    })

    it('應該在 PATCH 請求中序列化 body', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true })
      })

      const { apiFetch } = useFetch()
      const body = { name: 'Updated' }
      await apiFetch('/members/123', { method: 'PATCH', body })

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify(body)
        })
      )
    })

    it('應該在 GET 請求中不包含 body', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true })
      })

      const { apiFetch } = useFetch()
      await apiFetch('/members', { method: 'GET', body: { test: true } })

      const calledOptions = mockFetch.mock.calls[0]![1] as RequestInit
      expect(calledOptions.body).toBeUndefined()
    })
  })

  describe('apiFetch - 錯誤處理', () => {
    it('應該在 HTTP 錯誤時拋出 Error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: () => Promise.resolve({ error: 'Bad Request' })
      })

      const { apiFetch } = useFetch()

      await expect(apiFetch('/test')).rejects.toThrow('Bad Request')
    })

    it('應該使用 HTTP 狀態碼作為後備錯誤訊息', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: () => Promise.resolve({})
      })

      const { apiFetch } = useFetch()

      await expect(apiFetch('/test')).rejects.toThrow('HTTP 500')
    })
  })

  describe('readItems - 分頁、搜尋、排序', () => {
    it('應該返回 data 和 total', async () => {
      const mockData = [
        { id: '1', name: 'Member 1' },
        { id: '2', name: 'Member 2' }
      ]
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          success: true,
          data: mockData,
          pagination: { total: 50, page: 1, limit: 20, totalPages: 3 }
        })
      })

      const { readItems } = useFetch()
      const result = await readItems<{ id: string; name: string }>('members')

      expect(result.data).toEqual(mockData)
      expect(result.total).toBe(50)
    })

    it('應該處理分頁參數', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: [], pagination: { total: 0 } })
      })

      const { readItems } = useFetch()
      await readItems('members', { page: 2, limit: 10 })

      const calledUrl = mockFetch.mock.calls[0]![0] as string
      expect(calledUrl).toContain('page=2')
      expect(calledUrl).toContain('limit=10')
    })

    it('應該處理搜尋參數', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: [], pagination: { total: 0 } })
      })

      const { readItems } = useFetch()
      await readItems('members', { search: 'john' })

      const calledUrl = mockFetch.mock.calls[0]![0] as string
      expect(calledUrl).toContain('search=john')
    })

    it('應該處理排序參數', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: [], pagination: { total: 0 } })
      })

      const { readItems } = useFetch()
      await readItems('members', { sort: 'created_at', sortOrder: 'desc' })

      const calledUrl = mockFetch.mock.calls[0]![0] as string
      expect(calledUrl).toContain('sortBy=created_at')
      expect(calledUrl).toContain('sortOrder=desc')
    })

    it('應該處理篩選參數', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: [], pagination: { total: 0 } })
      })

      const { readItems } = useFetch()
      await readItems('members', {
        filter: { status: 'active', branch_id: 'branch-1' }
      })

      const calledUrl = mockFetch.mock.calls[0]![0] as string
      expect(calledUrl).toContain('status=active')
      expect(calledUrl).toContain('branch_id=branch-1')
    })

    it('應該忽略 undefined 和 null 的篩選值', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: [], pagination: { total: 0 } })
      })

      const { readItems } = useFetch()
      await readItems('members', {
        filter: { status: 'active', branch_id: undefined, plan_id: null }
      })

      const calledUrl = mockFetch.mock.calls[0]![0] as string
      expect(calledUrl).toContain('status=active')
      expect(calledUrl).not.toContain('branch_id')
      expect(calledUrl).not.toContain('plan_id')
    })

    it('應該在沒有分頁資訊時返回空陣列和 total 0', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true })
      })

      const { readItems } = useFetch()
      const result = await readItems('members')

      expect(result.data).toEqual([])
      expect(result.total).toBe(0)
    })
  })

  describe('apiFetch - 非 JSON 錯誤回應', () => {
    it('非 JSON 的錯誤 body 仍拋出帶狀態碼的 ApiError', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: () => Promise.reject(new SyntaxError('Unexpected token <'))
      })

      const { apiFetch } = useFetch()
      const error = await apiFetch('/missing').catch((e: unknown) => e)

      expect(error).toBeInstanceOf(ApiError)
      expect((error as ApiError).status).toBe(404)
      expect((error as ApiError).message).toBe('HTTP 404')
    })
  })

  describe('readItem - 單項讀取', () => {
    it('應該成功讀取單一項目', async () => {
      const mockMember = { id: 'member-1', name: 'John Doe' }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: mockMember })
      })

      const { readItem } = useFetch()
      const result = await readItem<{ id: string; name: string }>('members', 'member-1')

      expect(result).toEqual(mockMember)
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/members/member-1',
        expect.any(Object)
      )
    })

    it('404 時返回 null', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: () => Promise.resolve({ success: false, error: '不存在' })
      })

      const { readItem } = useFetch()
      expect(await readItem('members', 'non-existent')).toBeNull()
    })

    it('其他錯誤（403 / 500 / 網路）會拋出，而不是偽裝成找不到', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: () => Promise.resolve({ success: false, error: '權限不足' })
      })
      const { readItem } = useFetch()
      await expect(readItem('members', 'member-1')).rejects.toThrow('權限不足')

      mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await expect(readItem('members', 'member-1')).rejects.toThrow('Failed to fetch')
    })

    it('應該在沒有 data 時返回 null', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true })
      })

      const { readItem } = useFetch()
      const result = await readItem('members', 'member-1')

      expect(result).toBeNull()
    })
  })

  describe('createItem - 創建項目', () => {
    it('應該成功創建項目', async () => {
      const newMember = { name: 'John', email: 'john@example.com' }
      const createdMember = { id: 'member-1', ...newMember }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: createdMember })
      })

      const { createItem } = useFetch()
      const result = await createItem('members', newMember)

      expect(result).toEqual(createdMember)
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/members',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify(newMember)
        })
      )
    })

    it('400 時拋出後端錯誤訊息（不再回傳 null 讓頁面顯示成功）', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: () => Promise.resolve({ success: false, error: '請輸入姓名' })
      })

      const { createItem } = useFetch()
      await expect(createItem('members', { name: '' })).rejects.toThrow('請輸入姓名')
    })
  })

  describe('updateItem - 更新項目', () => {
    it('應該成功更新項目', async () => {
      const updateData = { name: 'Updated Name' }
      const updatedMember = { id: 'member-1', name: 'Updated Name' }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true, data: updatedMember })
      })

      const { updateItem } = useFetch()
      const result = await updateItem('members', 'member-1', updateData)

      expect(result).toEqual(updatedMember)
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8056/api/members/member-1',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify(updateData)
        })
      )
    })

    it('失敗時拋出錯誤', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: () => Promise.resolve({ success: false, error: '會員不存在' })
      })

      const { updateItem } = useFetch()
      await expect(updateItem('members', 'member-1', { name: 'Test' })).rejects.toBeInstanceOf(ApiError)
    })
  })
})

