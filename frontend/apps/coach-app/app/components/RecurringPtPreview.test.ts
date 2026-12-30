import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { computed, ref, watch } from 'vue'
import RecurringPtPreview from './RecurringPtPreview.vue'

vi.stubGlobal('computed', computed)
vi.stubGlobal('ref', ref)
vi.stubGlobal('watch', watch)

const mockBookRecurring = vi.fn()
vi.mock('~/composables/useCoachPt', () => ({
  useCoachPt: () => ({ bookRecurring: mockBookRecurring }),
}))

const toast = { success: vi.fn(), error: vi.fn() }
vi.stubGlobal('useToast', () => toast)

const baseProps = {
  request: { memberId: 'm-1', startTime: '19:00' },
  firstDate: '2027-01-05',
  disabled: false,
}

describe('RecurringPtPreview', () => {
  afterEach(() => { vi.useRealTimers() })
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T10:00:00+08:00'))
  })

  it('re-previews on uncheck so a NO_CREDITS date becomes bookable, disables skipped checkboxes, and submits only bookable dates', async () => {
    const dates = ['2027-01-05', '2027-01-12', '2027-01-19', '2027-01-26']
    mockBookRecurring
      // 1) initial 10-week preview on mount
      .mockResolvedValueOnce({ created: [], skipped: [] })
      // 2) 4-week preview: date[2] unavailable, date[3] NO_CREDITS
      .mockResolvedValueOnce({
        created: [
          { id: '1', date: dates[0] },
          { id: '2', date: dates[1] },
        ],
        skipped: [
          { date: dates[2], code: 'SLOT_UNAVAILABLE', error: '教練當天不開放' },
          { date: dates[3], code: 'NO_CREDITS', error: '剩餘堂數不足' },
        ],
      })

    const wrapper = mount(RecurringPtPreview, { props: baseProps })
    await flushPromises()
    await wrapper.find('input[type="number"]').setValue(4)
    await flushPromises()

    const checkboxes = wrapper.findAll('input[type="checkbox"]')
    expect(checkboxes).toHaveLength(4)
    expect((checkboxes[2]!.element as HTMLInputElement).disabled).toBe(true)
    expect(wrapper.text()).toContain('教練當天不開放')
    expect(wrapper.text()).toContain('剩餘堂數不足')

    // 3) Uncheck date[1] -> triggers fresh preview without date[1], date[3] becomes bookable
    mockBookRecurring.mockResolvedValueOnce({
      created: [
        { id: '1', date: dates[0] },
        { id: '4', date: dates[3] },
      ],
      skipped: [
        { date: dates[2], code: 'SLOT_UNAVAILABLE', error: '教練當天不開放' },
      ],
    })
    await checkboxes[1]!.trigger('change')
    await flushPromises()

    const lastPreviewCall = mockBookRecurring.mock.calls.at(-1)!
    expect(lastPreviewCall[0].dates).toEqual([dates[0], dates[2], dates[3]])
    expect(lastPreviewCall[1]).toBe(true)
    expect((wrapper.findAll('input[type="checkbox"]')[3]!.element as HTMLInputElement).disabled).toBe(false)

    // 4) Submit sends only bookable dates with preview=false
    mockBookRecurring.mockResolvedValueOnce({
      created: [{ id: '1', date: dates[0] }, { id: '4', date: dates[3] }],
      skipped: [],
    })
    const btn = wrapper.find('button.btn-primary')
    expect(btn.text()).toContain('安排 2 堂')
    await btn.trigger('click')
    await flushPromises()

    expect(mockBookRecurring.mock.calls.at(-1)).toEqual([
      { memberId: 'm-1', startTime: '19:00', dates: [dates[0], dates[3]] },
      false,
    ])
    expect(wrapper.emitted('booked')).toHaveLength(1)
  })

  it('ignores stale preview responses that arrive out of order and disables submit when fewer than 2 dates are bookable', async () => {
    let resolveSlow!: (v: unknown) => void
    const slow = new Promise(r => { resolveSlow = r })
    mockBookRecurring
      .mockReturnValueOnce(slow)
      .mockResolvedValueOnce({
        created: [{ id: '1', date: '2027-01-05' }],
        skipped: [{ date: '2027-01-12', code: 'SLOT_TAKEN', error: '該時段已有課' }],
      })

    const wrapper = mount(RecurringPtPreview, { props: baseProps })
    await wrapper.find('input[type="number"]').setValue(2)
    await flushPromises()

    // Now resolve the earlier slow request — it must be ignored
    resolveSlow({
      created: [
        { id: '1', date: '2027-01-05' },
        { id: '2', date: '2027-01-12' },
        { id: '3', date: '2027-01-19' },
      ],
      skipped: [],
    })
    await flushPromises()

    expect(wrapper.text()).toContain('可排的日期不足 2 天，請改用「只排這堂」')
    expect((wrapper.find('button.btn-primary').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('rechecks partners and size, ignoring a late response for the previous partner', async () => {
    let finish!: (v: unknown) => void
    const request = { ...baseProps.request, groupSize: 2, partnerIds: ['a'] }
    mockBookRecurring.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce({ created: [], skipped: [{ date: baseProps.firstDate, code: 'NO_CREDITS', error: '小美：剩餘堂數不足' }] })
    const wrapper = mount(RecurringPtPreview, { props: { ...baseProps, request } })
    await wrapper.setProps({ request: { ...request, partnerIds: ['b'] } })
    await flushPromises()
    finish({ created: [], skipped: [] })
    await flushPromises()
    expect(wrapper.text()).toContain('小美：剩餘堂數不足')
    const larger = { ...request, partnerIds: ['b'], groupSize: 3 }
    const result = { created: [{ id: '1', date: baseProps.firstDate }, { id: '2', date: '2027-01-12' }], skipped: [] }
    mockBookRecurring.mockResolvedValueOnce(result).mockResolvedValueOnce(result)
    await wrapper.setProps({ request: larger })
    expect(wrapper.get('button.btn-primary').attributes('disabled')).toBeDefined()
    await flushPromises()
    expect(mockBookRecurring).toHaveBeenLastCalledWith(expect.objectContaining(larger), true)
    await wrapper.get('button.btn-primary').trigger('click')
    expect(mockBookRecurring).toHaveBeenLastCalledWith({ ...larger, dates: [baseProps.firstDate, '2027-01-12'] }, false)
  })
})
