import { mount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Page from './[leadId].vue'

vi.mock('~/composables/useStoreManager', () => ({ useStoreManager: () => ({ isStoreManager: ref(true) }) }))

const lead = {
  id: 'l1', fullName: '陳小華', status: 'NEW', createdAt: '2026-03-01T02:00:00Z', assignedToId: null,
  assignedTo: null, activities: []
}
const api = {
  getLead: vi.fn(), updateLead: vi.fn(), assignLead: vi.fn(), deleteLead: vi.fn(), convertToMember: vi.fn(),
  addActivity: vi.fn(), getStatusLabel: (s: string) => `status:${s}`, getSourceLabel: (s: string) => s
}
const toast = { success: vi.fn(), error: vi.fn() }

async function open() {
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useRoute', () => ({ params: { leadId: 'l1' } }))
  vi.stubGlobal('useRouter', () => ({ push: vi.fn(), back: vi.fn() }))
  vi.stubGlobal('useToast', () => toast)
  vi.stubGlobal('useConfirm', () => ({ confirm: vi.fn().mockResolvedValue(true) }))
  vi.stubGlobal('useLeads', () => api)
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'admin' }) }))
  vi.stubGlobal('useEmployees', () => ({ fetchAllEmployees: vi.fn().mockResolvedValue([{ id: 'e1', fullName: '王教練' }]) }))
  const page = mount(Page, { global: { stubs: { teleport: true, transition: true, NuxtLink: true } } })
  await flushPromises()
  // Later reloads stay pending, so what is on screen comes from the write alone
  api.getLead.mockReturnValue(new Promise(() => {}))
  return page
}

const button = (page: Awaited<ReturnType<typeof open>>, text: string) =>
  page.findAll('button').find(b => b.text().includes(text))!

function deferred() {
  let resolve!: (value: unknown) => void
  return { promise: new Promise(r => { resolve = r }), resolve: (value: unknown) => resolve(value) }
}

describe('leads/[leadId].vue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getLead.mockReset().mockResolvedValue(structuredClone(lead))
  })

  it('shows the new stage before the server answers, and restores it on failure', async () => {
    const write = deferred()
    api.updateLead.mockReturnValue(write.promise)
    const page = await open()
    await page.find('button.status-btn').trigger('click')
    await page.find('.modal-body select').setValue('TRIAL')
    await button(page, '確定更新').trigger('click')

    expect(page.find('.status-btn').text()).toBe('status:TRIAL')
    expect(page.find('.modal-overlay').exists()).toBe(false)
    expect(toast.success).not.toHaveBeenCalled()

    write.resolve(null)
    await flushPromises()
    expect(page.find('.status-btn').text()).toBe('status:NEW')
  })

  it('shows the note at once, and gives the text back on failure', async () => {
    const write = deferred()
    api.addActivity.mockReturnValue(write.promise)
    const page = await open()
    const input = page.find('input[aria-label="紀錄內容"]')
    await input.setValue('已電話聯繫')
    await page.find('form.log-form').trigger('submit')

    expect(page.find('.tl').text()).toContain('已電話聯繫')
    expect((input.element as HTMLInputElement).value).toBe('')

    write.resolve(null)
    await flushPromises()
    expect(page.find('.tl').text()).not.toContain('已電話聯繫')
    expect((input.element as HTMLInputElement).value).toBe('已電話聯繫')
  })

  it('keeps newer text and names the failed note in the error', async () => {
    const write = deferred()
    api.addActivity.mockReturnValue(write.promise)
    const page = await open()
    const input = page.find('input[aria-label="紀錄內容"]')
    await input.setValue('第一則')
    await page.find('form.log-form').trigger('submit')
    await input.setValue('第二則')
    write.resolve(null)
    await flushPromises()

    expect((input.element as HTMLInputElement).value).toBe('第二則')
    expect(toast.error).toHaveBeenCalledWith('未能新增的跟進紀錄：第一則')
  })

  it('shows the assignee at once, and restores it on failure', async () => {
    const write = deferred()
    api.assignLead.mockReturnValue(write.promise)
    const page = await open()
    await button(page, '指派負責人').trigger('click')
    await page.find('.modal-body select').setValue('e1')
    await button(page, '確定指派').trigger('click')

    expect(page.find('.who__name').text()).toBe('王教練')

    write.resolve(null)
    await flushPromises()
    expect(page.text()).toContain('尚未指派')
  })

  it('keeps the lead when the reload after a write fails', async () => {
    api.updateLead.mockResolvedValue({ id: 'l1', status: 'TRIAL' })
    const page = await open()
    api.getLead.mockResolvedValue(null)
    await page.find('button.status-btn').trigger('click')
    await page.find('.modal-body select').setValue('TRIAL')
    await button(page, '確定更新').trigger('click')
    await flushPromises()

    expect(page.find('.status-btn').text()).toBe('status:TRIAL')
    expect(page.find('.loading-container').exists()).toBe(false)
  })

  it('offers a retry when the first load fails', async () => {
    api.getLead.mockResolvedValue(null)
    const page = await open()
    expect(page.text()).toContain('找不到潛在客戶')
  })
})
