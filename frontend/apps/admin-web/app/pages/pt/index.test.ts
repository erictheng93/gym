import { mount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { expect, it, vi } from 'vitest'
import { taipeiDate } from '@gym-nexus/shared/utils'
import Page from './index.vue'

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const mountOptions = {
  global: {
    stubs: {
      AppModal: {
        props: ['modelValue', 'title'],
        template: '<div v-if="modelValue" data-testid="cancel-modal"><h2>{{ title }}</h2><slot /></div>'
      }
    }
  }
}

it('defaults the date range to today through today + 6 days and clears to empty strings', async () => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'manager' }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  const list = vi.fn().mockResolvedValue({ data: [], pagination: { totalPages: 1 } })
  vi.stubGlobal('usePtSessions', () => ({ list, cancel: vi.fn() }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))

  const today = taipeiDate.format(new Date())
  const page = mount(Page, mountOptions)
  await flushPromises()
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ from: today, to: addDays(today, 6), page: 1 }))

  const [fromInput, toInput] = page.findAll('input[type="date"]')
  await fromInput!.setValue('')
  await toInput!.setValue('')
  await flushPromises()
  expect(list.mock.lastCall?.[0]).toEqual(expect.objectContaining({ from: '', to: '', page: 1 }))
  page.unmount()
})

it.each(['manager', 'staff'])('limits cancellation controls for %s and sends single cancel payload', async role => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ user: ref({ role }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  const cancel = vi.fn().mockResolvedValue({ data: { dates: ['2030-02-01'] } })
  vi.stubGlobal('usePtSessions', () => ({
    list: vi.fn().mockResolvedValue({ data: [{ id: '1', sessionDate: '2030-02-01', startTime: '12:00',
      endTime: '13:00', status: 'BOOKED', memberName: '陳學員', coachName: '林教練' }], pagination: { totalPages: 1 } }),
    cancel
  }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  const page = mount(Page, mountOptions)
  await flushPromises()
  expect(page.text()).toContain('陳學員')
  const button = page.findAll('button').find(b => b.text() === '取消預約')
  expect(Boolean(button)).toBe(role === 'manager')
  if (button) {
    await button.trigger('click')
    await flushPromises()
    const modal = page.get('[data-testid="cancel-modal"]')
    await modal.get('input[type="text"]').setValue('學員請假')
    await modal.get('button.btn-danger').trigger('click')
    await flushPromises()
    expect(cancel).toHaveBeenCalledWith('1', { reason: '學員請假', following: false, preview: false })
  }
  page.unmount()
})

it('previews and cancels following sessions in bulk', async () => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'manager' }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  const cancel = vi.fn()
    .mockResolvedValueOnce({ data: { dates: ['2030-02-01', '2030-02-08', '2030-02-15'] } })
    .mockResolvedValueOnce({ data: { dates: ['2030-02-01', '2030-02-08', '2030-02-15'] } })
  vi.stubGlobal('usePtSessions', () => ({
    list: vi.fn().mockResolvedValue({ data: [{ id: '1', sessionDate: '2030-02-01', startTime: '12:00',
      endTime: '13:00', status: 'BOOKED', memberName: '陳學員', coachName: '林教練' }], pagination: { totalPages: 1 } }),
    cancel
  }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  const page = mount(Page, mountOptions)
  await flushPromises()

  await page.findAll('button').find(b => b.text() === '取消預約')!.trigger('click')
  await flushPromises()
  const modal = page.get('[data-testid="cancel-modal"]')
  const radios = modal.findAll('input[type="radio"]')
  expect(radios).toHaveLength(2)
  await radios[1]!.setValue(true)
  await flushPromises()

  expect(cancel).toHaveBeenNthCalledWith(1, '1', { following: true, preview: true })
  expect(modal.text()).toContain('3 堂')
  expect(modal.text()).toContain('2030-02-08')
  expect(modal.text()).toContain('2030-02-15')

  await modal.get('button.btn-danger').trigger('click')
  await flushPromises()
  expect(cancel).toHaveBeenNthCalledWith(2, '1', { reason: undefined, following: true, preview: false })
  page.unmount()
})

it('disables confirm while following preview is loading, and hides following option for started sessions', async () => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'manager' }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  let resolvePreview!: (value: { data: { dates: string[] } }) => void
  const cancel = vi.fn().mockImplementationOnce(() => new Promise(resolve => { resolvePreview = resolve }))
  vi.stubGlobal('usePtSessions', () => ({
    list: vi.fn().mockResolvedValue({
      data: [
        { id: 'future', sessionDate: '2030-02-01', startTime: '12:00', endTime: '13:00', status: 'BOOKED', memberName: '未來學員', coachName: '林教練' },
        { id: 'started', sessionDate: '2020-01-01', startTime: '09:00', endTime: '10:00', status: 'BOOKED', memberName: '已開始學員', coachName: '林教練' },
      ],
      pagination: { totalPages: 1 }
    }),
    cancel
  }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  const page = mount(Page, mountOptions)
  await flushPromises()

  const buttons = page.findAll('button').filter(b => b.text() === '取消預約')
  expect(buttons).toHaveLength(2)

  // Future session: confirm disabled while following preview is pending
  await buttons[0]!.trigger('click')
  await flushPromises()
  const modal = () => page.get('[data-testid="cancel-modal"]')
  await modal().findAll('input[type="radio"]')[1]!.setValue(true)
  expect(modal().get('button.btn-danger').attributes('disabled')).toBeDefined()

  resolvePreview({ data: { dates: ['2030-02-01', '2030-02-08'] } })
  await flushPromises()
  expect(modal().get('button.btn-danger').attributes('disabled')).toBeUndefined()
  await modal().findAll('button').find(b => b.text() === '返回')!.trigger('click')

  // Started session: only single-cancel radio is shown
  await buttons[1]!.trigger('click')
  await flushPromises()
  expect(modal().findAll('input[type="radio"]')).toHaveLength(1)
  expect(modal().text()).not.toContain('這堂與之後的同一時段')
  page.unmount()
})

it('returns to the previous page after cancelling the last booking on a page', async () => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'manager' }) }))
  const row = { id: 'last', sessionDate: '2030-02-01', memberName: '學員', startTime: '10:00', endTime: '11:00', status: 'BOOKED' }
  let cancelled = false
  const list = vi.fn(async ({ page }: { page: number }) => ({
    data: page === 2 && cancelled ? [] : [row], pagination: { totalPages: cancelled ? 1 : 2 }
  }))
  vi.stubGlobal('usePtSessions', () => ({ list, cancel: async () => { cancelled = true; return { data: { dates: ['2030-02-01'] } } } }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  const wrapper = mount(Page, mountOptions)
  await flushPromises()
  await wrapper.findAll('button').find(b => b.text() === '下一頁')!.trigger('click')
  await flushPromises()
  await wrapper.findAll('button').find(b => b.text() === '取消預約')!.trigger('click')
  await flushPromises()
  await wrapper.get('[data-testid="cancel-modal"] button.btn-danger').trigger('click')
  await flushPromises()
  expect(list.mock.lastCall?.[0].page).toBe(1)
  wrapper.unmount()
})

it('labels how attendance was recorded', async () => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'staff' }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  const row = { sessionDate: '2030-02-01', startTime: '12:00', endTime: '13:00', status: 'COMPLETED', memberName: '學員', coachName: '教練' }
  vi.stubGlobal('usePtSessions', () => ({ list: vi.fn().mockResolvedValue({ data: [
    { ...row, id: 'qr', attendanceMethod: 'QR' }, { ...row, id: 'manual', attendanceMethod: 'MANUAL' }, { ...row, id: 'cron', status: 'NO_SHOW', attendanceMethod: null },
  ], pagination: { totalPages: 1 } }), cancel: vi.fn() }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  const page = mount(Page, mountOptions)
  await flushPromises()
  expect(page.findAll('.method').map(b => b.text())).toEqual(['QR', '手動', '未記錄'])
  page.unmount()
})

async function openGroup(cancel: ReturnType<typeof vi.fn>, anotherLesson = false) {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'manager' }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  const row = { sessionDate: '2030-02-01', startTime: '12:00', endTime: '13:00', status: 'BOOKED',
    groupId: 'g', groupSize: 2, groupCount: 2, planGroupSize: 2 }
  const data = [
    { ...row, id: 'a', memberName: '林同學' },
    { ...row, id: 'b', memberName: '張同學' },
    { ...row, id: 'c', memberName: '陳同學', groupId: null, groupSize: 1, groupCount: 1 },
    ...(anotherLesson ? [{ ...row, id: 'd', memberName: '林同學', groupId: 'g2', sessionDate: '2030-02-02', groupCount: 1 }] : []),
  ]
  vi.stubGlobal('usePtSessions', () => ({ list: async () => ({ data }), cancel }))
  const page = mount(Page, mountOptions)
  await flushPromises()
  await page.get('tbody button').trigger('click')
  return page
}

it('keeps a row per member, flags mismatched packs and defaults to just that member', async () => {
  const cancel = vi.fn().mockResolvedValue({ data: { dates: ['2030-02-01'], affected: 1 } })
  const page = await openGroup(cancel)
  expect(page.findAll('tbody tr').map(row => row.text())).toEqual([
    expect.stringContaining('一對二・2／2 人'),
    expect.stringContaining('一對二・2／2 人'),
    expect.stringContaining('一對二套票')
  ])
  expect(page.get('tbody tr').text()).not.toContain('套票')
  const modal = page.get('[data-testid="cancel-modal"]')
  expect(modal.text()).toContain('只取消這位')
  expect(modal.text()).toContain('取消整堂')
  expect(cancel).not.toHaveBeenCalled()
  await modal.get('button.btn-danger').trigger('click')
  expect(cancel).toHaveBeenCalledWith('a', { following: false, preview: false })
  page.unmount()
})

it('resets whole-group cancellation to one student when opening another lesson', async () => {
  const cancel = vi.fn().mockResolvedValue({ data: { dates: ['2030-02-01'], affected: 2 } })
  const page = await openGroup(cancel, true)
  await page.get('input[name="cancel-scope"][value="true"]').setValue()
  await flushPromises()
  await page.get('.cancel-actions .btn-secondary').trigger('click')
  await page.findAll('tbody button').at(-1)!.trigger('click')
  expect(page.get<HTMLInputElement>('input[name="cancel-scope"][value="false"]').element.checked).toBe(true)
  await page.get('.cancel-actions .btn-danger').trigger('click')
  expect(cancel).toHaveBeenLastCalledWith('d', { following: false, preview: false })
  page.unmount()
})

it('previews all members before cancelling just one group lesson', async () => {
  const cancel = vi.fn().mockResolvedValue({ data: { dates: ['2030-02-01'], affected: 2 } })
  const page = await openGroup(cancel)
  const modal = page.get('[data-testid="cancel-modal"]')
  await modal.findAll('label').find(label => label.text() === '取消整堂')!.get('input').setValue(true)
  await flushPromises()
  expect(modal.get('.cancel-preview').text()).toContain('1 堂，共 2 人')
  await modal.get('button.btn-danger').trigger('click')
  expect(cancel).toHaveBeenLastCalledWith('a', { wholeGroup: true, following: false, preview: false })
  page.unmount()
})

it('requires the current whole-group preview before confirming and counts bookings separately from dates', async () => {
  let resolvePreview!: (value: unknown) => void
  const result = { data: { dates: ['2030-02-01', '2030-02-08'], affected: 4 } }
  const cancel = vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { resolvePreview = resolve }))
    .mockResolvedValue(result)
  const page = await openGroup(cancel)
  const modal = page.get('[data-testid="cancel-modal"]')
  const choose = (text: string) => modal.findAll('label').find(label => label.text() === text)!.get('input').setValue(true)
  const confirm = modal.get('button.btn-danger')
  await choose('取消整堂')
  expect(cancel).toHaveBeenCalledWith('a', { wholeGroup: true, following: false, preview: true })
  expect(confirm.attributes('disabled')).toBeDefined()
  await choose('這堂與之後的同一時段')
  await flushPromises()
  resolvePreview({ data: { dates: ['2030-02-01'], affected: 2 } })
  await flushPromises()
  expect(confirm.attributes('disabled')).toBeUndefined()
  expect(modal.text()).toContain('2 堂')
  expect(modal.text()).toContain('4 人次')
  expect(modal.text()).toContain('2030-02-08')
  await confirm.trigger('click')
  expect(cancel).toHaveBeenNthCalledWith(3, 'a', { wholeGroup: true, following: true, preview: false })
  page.unmount()
})

it('blocks failed whole-group previews and allows switching back to a single seat', async () => {
  const page = await openGroup(vi.fn().mockRejectedValue(new Error('名單已變更')))
  const modal = page.get('[data-testid="cancel-modal"]')
  const choose = (text: string) => modal.findAll('label').find(label => label.text() === text)!.get('input').setValue(true)
  await choose('取消整堂')
  await flushPromises()
  expect(modal.get('[role="alert"]').text()).toContain('名單已變更')
  expect(modal.get('button.btn-danger').attributes('disabled')).toBeDefined()
  await choose('只取消這位')
  expect(modal.find('[role="alert"]').exists()).toBe(false)
  expect(modal.get('button.btn-danger').attributes('disabled')).toBeUndefined()
  page.unmount()
})

it.each(['manager', 'staff'])('labels how a lesson was checked in and lets a %s open a signature only if a manager', async role => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ user: ref({ role }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  const lesson = { sessionDate: '2030-02-01', startTime: '12:00', endTime: '13:00', status: 'COMPLETED', coachName: '林教練', hasSignature: false }
  const signature = vi.fn()
    .mockRejectedValueOnce(new Error('連線中斷'))
    .mockResolvedValueOnce({ data: { signedAt: '2030-02-01T04:05:06Z', strokes: [[{ x: 10, y: 20 }, { x: 60, y: 40 }], [{ x: 5, y: 5 }]] } })
  vi.stubGlobal('usePtSessions', () => ({ cancel: vi.fn(), signature, list: vi.fn().mockResolvedValue({ pagination: { totalPages: 1 }, data: [
    { ...lesson, id: 'signed', memberName: '簽名學員', attendanceMethod: 'SIGNATURE', hasSignature: true },
    { ...lesson, id: 'scanned', memberName: '掃碼學員', attendanceMethod: 'QR' },
    { ...lesson, id: 'marked', memberName: '手動學員', attendanceMethod: 'MANUAL' }
  ] }) }))
  const page = mount(Page, mountOptions)
  await flushPromises()
  expect(page.findAll('.method').map(badge => badge.text())).toEqual(['簽名', 'QR', '手動'])
  const buttons = page.findAll('button').filter(b => b.text() === '查看簽名')
  expect(buttons).toHaveLength(role === 'manager' ? 1 : 0)
  if (role === 'manager') {
    await buttons[0]!.trigger('click')
    await flushPromises()
    expect(page.get('[role="alert"]').text()).toContain('連線中斷')
    expect(page.find('svg[aria-label="會員簽名"]').exists()).toBe(false)
    await page.findAll('button').find(b => b.text() === '重試')!.trigger('click')
    await flushPromises()
    expect(signature.mock.calls).toEqual([['signed'], ['signed']])
    const modal = page.get('[data-testid="cancel-modal"]')
    expect(modal.text()).toContain('簽名學員')
    expect(modal.text()).toMatch(/2030\/02\/01\s12:05:06/)
    const ink = modal.get('svg[role="img"][aria-label="會員簽名"]')
    expect(ink.element.getAttribute('viewBox')).toBe('-5 -5 75 55')
    expect(ink.findAll('path').map(path => path.attributes('d'))).toEqual(['M 10 20 L 60 40', 'M 5 5 L 5 5'])
  }
  page.unmount()
})

it('keeps the list while reloading after a cancel, and when that reload fails', async () => {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'manager' }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  let reject!: (reason: Error) => void
  const row = { id: '1', sessionDate: '2030-02-01', startTime: '12:00', endTime: '13:00', status: 'BOOKED', memberName: '陳學員' }
  const list = vi.fn().mockResolvedValueOnce({ data: [row], pagination: { totalPages: 1 } })
    .mockImplementation(() => new Promise((_, fail) => { reject = fail }))
  vi.stubGlobal('usePtSessions', () => ({ list, cancel: vi.fn().mockResolvedValue({ data: { dates: ['2030-02-01'] } }) }))
  const page = mount(Page, mountOptions)
  await flushPromises()
  await page.get('tbody button').trigger('click')
  await page.get('.cancel-actions .btn-danger').trigger('click')
  await flushPromises()
  expect(page.get('tbody tr').text()).toContain('已取消')
  reject(new Error('連線中斷'))
  await flushPromises()
  expect(page.get('[role="alert"]').text()).toContain('連線中斷')
  expect(page.get('tbody tr').text()).toContain('陳學員')
  page.unmount()
})

const past = { id: '1', sessionDate: '2020-02-01', startTime: '12:00', endTime: '13:00', memberName: '陳學員', coachName: '林教練',
  groupCount: 1, attendanceMethod: null, countDeducted: false, attendanceCorrected: false, deductNoShow: false }

async function markPage(rows: object[], markAttendance = vi.fn(), role = 'manager') {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useAuth', () => ({ user: ref({ role }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  vi.stubGlobal('useToast', () => ({ success: vi.fn(), error: vi.fn() }))
  const list = vi.fn().mockResolvedValueOnce({ data: rows, pagination: { totalPages: 1 } }).mockReturnValue(new Promise(() => {}))
  vi.stubGlobal('usePtSessions', () => ({ list, cancel: vi.fn(), markAttendance }))
  const page = mount(Page, mountOptions)
  await flushPromises()
  return page
}
const markButtons = (page: Awaited<ReturnType<typeof markPage>>) => page.findAll('tbody button').filter(b => b.text() === '補點名')

it('offers roll call only for started lessons that can still change, and only to managers', async () => {
  const rows = [{ ...past, id: 'a', status: 'BOOKED' }, { ...past, id: 'b', status: 'NO_SHOW' }, { ...past, id: 'c', status: 'COMPLETED' },
    { ...past, id: 'd', status: 'CANCELLED' }, { ...past, id: 'e', status: 'COMPLETED', attendanceCorrected: true },
    { ...past, id: 'f', status: 'BOOKED', sessionDate: '2099-01-01' }]
  const page = await markPage(rows)
  expect(page.findAll('tbody tr').map(row => row.text().includes('補點名'))).toEqual([true, true, true, false, false, false])
  page.unmount()
  const desk = await markPage(rows, vi.fn(), 'staff')
  expect(markButtons(desk)).toHaveLength(0)
  desk.unmount()
})

it('marks a lesson nobody marked, after a choice and a reason, and shows a refusal in the dialog', async () => {
  const refused = '教練 2020-02 的薪資單已核准，無法更改點名；請先由管理員還原薪資核准'
  const markAttendance = vi.fn().mockRejectedValueOnce({ data: { error: refused } }).mockResolvedValue({ data: {} })
  const page = await markPage([{ ...past, status: 'BOOKED' }], markAttendance)
  await markButtons(page)[0]!.trigger('click')
  const modal = page.get('[data-testid="cancel-modal"]')
  const confirm = modal.get<HTMLButtonElement>('button[type="submit"]')
  await modal.get('input[type="text"]').setValue(' 教練忘記點名 ')
  expect(confirm.element.disabled).toBe(true)
  await modal.findAll('input[type="radio"]')[0]!.setValue()
  expect(modal.text()).toContain('會扣 1 堂')
  expect(confirm.element.disabled).toBe(false)
  await modal.get('form').trigger('submit')
  await flushPromises()
  expect(markAttendance).toHaveBeenLastCalledWith('1', true, '教練忘記點名')
  expect(modal.get('[role="alert"]').text()).toBe(refused)
  await modal.get('form').trigger('submit')
  await flushPromises()
  expect(page.find('[data-testid="cancel-modal"]').exists()).toBe(false)
  expect(page.get('.session-status').text()).toContain('已到')
  page.unmount()
})

it.each([
  ['NO_SHOW', false, false, '更正為「已到」', '會扣 1 堂'],
  ['NO_SHOW', true, true, '更正為「已到」', '不會再扣'],
  ['COMPLETED', true, false, '更正為「未到」', '會退回已扣的 1 堂'],
  ['COMPLETED', true, true, '更正為「未到」', '不會再扣']
])('says what correcting a %s lesson does to the pack (charged %s, no-shows charged %s)', async (status, countDeducted, deductNoShow, change, charge) => {
  const page = await markPage([{ ...past, status, countDeducted, deductNoShow }])
  await markButtons(page)[0]!.trigger('click')
  const text = page.get('[data-testid="cancel-modal"]').text()
  expect(text).toContain(change)
  expect(text).toContain(charge)
  page.unmount()
})
