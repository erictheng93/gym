import { describe, it, expect } from 'vitest'
import { mockFetchInstance } from '@test/setup'
import { useLeaveRequests } from './useLeaveRequests'

describe('useLeaveRequests - 過期回應', () => {
  it('a slower, older list response does not overwrite the newer one', async () => {
    let finishOld!: (value: { data: unknown[], total: number }) => void
    mockFetchInstance.readItems
      .mockReturnValueOnce(new Promise(resolve => { finishOld = resolve }))
      .mockResolvedValueOnce({ data: [{ id: 'new' }], total: 1 })
    const { fetchLeaveRequests, leaveRequests, leavesTotalCount, isLeavesLoading } = useLeaveRequests()

    const older = fetchLeaveRequests({ status: 'APPROVED' })
    await fetchLeaveRequests({ status: 'PENDING' })
    finishOld({ data: [{ id: 'old' }], total: 9 })
    await older

    expect(leaveRequests.value).toEqual([{ id: 'new' }])
    expect(leavesTotalCount.value).toBe(1)
    expect(isLeavesLoading.value).toBe(false)
  })
})
