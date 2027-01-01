import { afterEach, expect, it, vi } from 'vitest'
import { useUsers } from './useUsers'

vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
afterEach(() => vi.unstubAllGlobals())

it('keeps the joined employee and leaves the list loading flag alone on an update', async () => {
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  const employee = { id: 'e1', fullName: '張三', employeeCode: 'E1' }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { id: 'u1', isActive: false, employeeId: 'e1' } }) }))
  const { users, isLoading, updateUser } = useUsers()
  users.value = [{ id: 'u1', email: 'a@b.c', isActive: true, employeeId: 'e1', employee } as never]
  const write = updateUser('u1', { isActive: false })
  expect(isLoading.value).toBe(false)
  await write
  expect(users.value[0]).toMatchObject({ isActive: false, email: 'a@b.c', employee })
})
