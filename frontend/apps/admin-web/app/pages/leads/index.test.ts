import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import Page from './index.vue'

vi.mock('~/composables/useStoreManager', () => ({ useStoreManager: () => ({ isStoreManager: ref(true) }) }))

const Table = defineComponent({
  props: { data: { type: Array, default: () => [] }, selected: { type: Array, default: () => [] } },
  emits: ['update:selected'],
  template: `<div><button class="all" @click="$emit('update:selected', data.map(r => r.id))">all</button>
    <slot name="batch-actions" :count="selected.length" />
    <p v-for="row in data" :key="row.id" class="row"><slot name="assignee" :row="row" /></p></div>`
})

it('shows the new assignee on every row at once and restores only the failed ones', async () => {
  const leads = ref([{ id: 'l1', assignedTo: null, assignedToId: null }, { id: 'l2', assignedTo: null, assignedToId: null }])
  const finish: ((value: unknown) => void)[] = []
  const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useToast', () => toast)
  vi.stubGlobal('useConfirm', () => ({ confirm: vi.fn().mockResolvedValue(true) }))
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'admin' }) }))
  vi.stubGlobal('useBranches', () => ({ branches: ref([]), fetchBranches: vi.fn() }))
  vi.stubGlobal('useEmployees', () => ({ fetchAllEmployees: vi.fn().mockResolvedValue([{ id: 'e1', fullName: '王教練' }]) }))
  vi.stubGlobal('useLeads', () => ({
    leads, totalCount: ref(2), isLoading: ref(false), fetchLeads: vi.fn(), deleteLead: vi.fn(),
    assignLead: vi.fn(() => new Promise(resolve => { finish.push(resolve) })),
    getStatusLabel: (s: string) => s, getSourceLabel: (s: string) => s
  }))
  const page = mount(Page, {
    global: {
      stubs: {
        teleport: true, NuxtLink: true, DataTable: Table, DataPagination: true,
        PageHeader: true, FilterBar: true, PageContainer: { template: '<div><slot /></div>' }
      }
    }
  })
  await flushPromises()
  const button = (text: string) => page.findAll('button').find(b => b.text() === text)!

  await page.find('button.all').trigger('click')
  await button('指派').trigger('click')
  await page.find('#assign-employee').setValue('e1')
  await button('確定指派').trigger('click')
  await flushPromises()

  expect(page.findAll('.row').map(r => r.text())).toEqual(['王王教練', '王王教練'])
  expect(page.find('[role="dialog"]').exists()).toBe(false)

  finish[0]!({ id: 'l1' })
  finish[1]!(null)
  await flushPromises()

  expect(page.findAll('.row').map(r => r.text())).toEqual(['王王教練', '未指派'])
  expect(page.find('.batch-toolbar').text()).toContain('已選擇 1 項')
  expect(toast.error).toHaveBeenCalledWith('1 筆潛在客戶指派失敗')
})
