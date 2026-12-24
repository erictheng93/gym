import { describe, it, expect, afterEach } from 'vitest'
import { mockAuthUser } from '@test/setup'
import { useHrAccess } from './useHrAccess'

const setRole = (role: string | null) => {
  mockAuthUser.value = (role ? { id: 'u1', role } : null) as unknown as typeof mockAuthUser.value
}

describe('useHrAccess', () => {
  afterEach(() => setRole('admin'))

  it.each([
    ['super_admin', true, true],
    ['admin', true, true],
    ['manager', true, false],
    ['vice_manager', true, false],
    ['hr', true, true],
    ['marketing', false, false],
    ['coach', false, false],
    ['staff', false, false]
  ])('%s: canViewHr=%s canManagePayroll=%s', (role, canView, canManage) => {
    setRole(role)
    const { canViewHr, canViewPayroll, canManagePayroll } = useHrAccess()

    expect(canViewHr.value).toBe(canView)
    expect(canViewPayroll.value).toBe(canManage || role === 'manager')
    expect(canManagePayroll.value).toBe(canManage)
  })

  it.each([
    ['manager', true, true, true], ['manager', false, false, false], ['hr', true, true, false], ['admin', false, true, true],
  ] as const)('%s with HR update %s may write %s and pay %s', (role, update, write, pay) => {
    mockAuthUser.value = { id: 'u1', role, permissions: { hr: { update } } } as unknown as typeof mockAuthUser.value
    const { canWritePayroll, canPay } = useHrAccess()
    expect(canWritePayroll.value).toBe(write)
    expect(canPay.value).toBe(pay)
  })

  it.each(['super_admin', 'admin', 'hr', 'manager'])('%s may create promotions only as admin', (role) => {
    setRole(role)
    expect(useHrAccess().canManagePromotions.value).toBe(role === 'admin')
  })

  it.each([
    ['super_admin', true, false], ['admin', true, true], ['hr', true, false], ['manager', true, true],
    ['vice_manager', false, false], ['staff', false, false]
  ])('%s: canDecideReviews=%s canManageTitles=%s', (role, decide, titles) => {
    setRole(role)
    const { canDecideReviews, canManageTitles } = useHrAccess()
    expect(canDecideReviews.value).toBe(decide)
    expect(canManageTitles.value).toBe(titles)
  })

  it('未登入時沒有任何權限', () => {
    setRole(null)
    const { canViewHr, canViewPayroll, canManagePayroll } = useHrAccess()

    expect(canViewHr.value).toBe(false)
    expect(canViewPayroll.value).toBe(false)
    expect(canManagePayroll.value).toBe(false)
  })
})
