import { afterEach, expect, it } from 'vitest'
import { mockAuthUser } from '@test/setup'
import { useStoreManager } from './useStoreManager'

const originalUser = mockAuthUser.value
afterEach(() => { mockAuthUser.value = originalUser })

it.each([
  ['admin', true], ['manager', true], ['vice_manager', false], ['staff', false], ['marketing', false], ['hr', false], ['super_admin', false]
] as const)('%s has store manager access: %s', (role, expected) => {
  mockAuthUser.value = { id: 'u1', role } as typeof mockAuthUser.value
  expect(useStoreManager().isStoreManager.value).toBe(expected)
})
