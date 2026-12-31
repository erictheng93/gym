import { computed } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { DashboardKPIs } from '~/composables/useDashboard'
import BranchComparison from './BranchComparison.vue'

vi.stubGlobal('computed', computed)

const kpis = {
  revenue: { by_branch: [{ branch_id: 'b1', branch_name: '台北店', revenue: '1000' }] },
  members: { by_branch: [] },
  operations: { by_branch: [] },
} as unknown as DashboardKPIs

describe('BranchComparison', () => {
  it('saves a typed revenue target', async () => {
    const wrapper = mount(BranchComparison, { props: { kpis, canEditTargets: true } })
    await wrapper.findAll('button').find(b => b.text() === '設定')!.trigger('click')
    await wrapper.find('input').setValue('50000')
    await wrapper.findAll('button').find(b => b.text() === '儲存')!.trigger('click')

    expect(wrapper.emitted('save-target')).toEqual([['b1', 50000]])
  })
  it('reopens the editor with a rejected amount', async () => {
    const wrapper = mount(BranchComparison, { props: { kpis, canEditTargets: true } })
    await wrapper.setProps({ failedTarget: { branchId: 'b1', amount: 70000 } })
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('70000')
  })
  it('offers no target editing without the permission', () => {
    const wrapper = mount(BranchComparison, { props: { kpis } })
    expect(wrapper.text()).toContain('未設定')
    expect(wrapper.find('button').exists()).toBe(false)
  })
})
