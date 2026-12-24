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

describe('useLeaveRequests - 寫入', () => {
  it('applyLeave sends the backend field names', async () => {
    mockFetchInstance.createItem.mockResolvedValueOnce({ id: 'lr-1' })

    await useLeaveRequests().applyLeave({
      employeeId: 'emp-1', leaveType: 'ANNUAL', startDate: '2026-02-02', endDate: '2026-02-02',
      daysRequested: 0.5, isHalfDay: true, halfDayType: 'PM'
    })

    expect(mockFetchInstance.createItem).toHaveBeenCalledWith('leave_requests', expect.objectContaining({
      employee_id: 'emp-1', leave_type: 'ANNUAL', start_date: '2026-02-02', end_date: '2026-02-02',
      days_requested: 0.5, is_half_day: true, half_day_type: 'PM'
    }))
  })

  it.each(['APPROVE', 'REJECT', 'CANCEL'] as const)('%s PATCHes only the action and notes', async (action) => {
    mockFetchInstance.apiFetch.mockResolvedValueOnce({ data: { id: 'lr-1' } })
    const { reviewLeave, cancelLeave } = useLeaveRequests()

    const result = action === 'CANCEL'
      ? await cancelLeave('lr-1', 'employee')
      : await reviewLeave('lr-1', 'supervisor', action, '備註')

    expect(result?.id).toBe('lr-1')
    expect(mockFetchInstance.apiFetch).toHaveBeenCalledWith('/leave_requests/lr-1', {
      method: 'PATCH', body: action === 'CANCEL' ? { action } : { action, notes: '備註' }
    })
  })
})
