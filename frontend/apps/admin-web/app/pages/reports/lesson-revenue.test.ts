import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { beforeEach, expect, it, vi } from 'vitest'
import Page from './lesson-revenue.vue'

const row = { id: 'l1', date: '2026-12-02', startTime: '09:00', memberName: '王小安', memberCode: 'M1', coachName: '林教練', branchName: '一館',
  lessonType: '教練課', contractNo: 'C-1', unitPrice: 333.33, amount: 333.34 }
const report = { total: 1133.34, lessons: 60, byCoach: [{ id: 'e1', name: '林教練', lessons: 60, amount: 1133.34 }],
  byBranch: [{ id: 'b1', name: '一館', lessons: 60, amount: 1133.34 }], rows: [row], totalPages: 2 }
const get = vi.fn(), download = vi.fn()
const page = async () => {
  const wrapper = mount(Page, { global: { stubs: { NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  get.mockReset().mockResolvedValue(report)
  download.mockReset().mockResolvedValue(true)
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useBranches', () => ({ branches: ref([{ id: 'b1', name: '一館' }]), fetchBranches: vi.fn() }))
  vi.stubGlobal('useReports', () => ({ getLessonRevenueReport: get, downloadReport: download }))
})

it('shows cents, the difference from payments and every lesson', async () => {
  const text = (await page()).text()
  expect(text).toContain('依實際出席認列，與收款金額不同')
  expect(text).toContain('NT$1,133.34')
  for (const cell of ['王小安', 'C-1', 'NT$333.33', 'NT$333.34']) expect(text).toContain(cell)
})

it('goes back to the first page when a filter changes and exports the same filter', async () => {
  const wrapper = await page()
  await wrapper.findAll('button').find(b => b.text() === '下一頁')!.trigger('click')
  await flushPromises()
  expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
  await wrapper.get('select[name="coach"]').setValue('e1')
  await flushPromises()
  expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, coachId: 'e1' }))
  await wrapper.findAll('button').find(b => b.text() === '匯出 Excel')!.trigger('click')
  const { page: _, ...filter } = get.mock.lastCall![0]
  expect(download).toHaveBeenCalledWith('lesson-revenue', filter)
})

it('tells a failed load apart from an empty period', async () => {
  get.mockResolvedValue(null)
  const failed = await page()
  expect(failed.text()).toContain('無法載入報表資料')
  get.mockResolvedValue({ total: 0, lessons: 0, byCoach: [], byBranch: [], rows: [], totalPages: 0 })
  await failed.findAll('button').find(b => b.text() === '重新載入')!.trigger('click')
  await flushPromises()
  expect(failed.text()).toContain('這段期間沒有認列的課程')
})
