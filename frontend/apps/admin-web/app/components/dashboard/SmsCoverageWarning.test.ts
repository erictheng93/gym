/**
 * SmsCoverageWarning behavior tests
 */

import { describe, it, expect, vi } from 'vitest'
import { computed } from 'vue'
import { mount } from '@vue/test-utils'
import SmsCoverageWarning from './SmsCoverageWarning.vue'
import type { SmsCoverage } from '~/composables/useHomeDashboard'

vi.stubGlobal('computed', computed)

const mountWarning = (coverage: SmsCoverage | null) => mount(SmsCoverageWarning, { props: { coverage } })

describe('SmsCoverageWarning', () => {
  it('lists every branch without SMS and tells the admin how to fix it', () => {
    const wrapper = mountWarning({
      complete: false,
      branchesWithoutSms: [{ id: 'b1', name: '台北總店' }, { id: 'b2', name: '新竹分店' }]
    })

    expect(wrapper.find('.sms-warning').exists()).toBe(true)
    expect(wrapper.findAll('.sms-warning__chip').map(c => c.text())).toEqual(['台北總店', '新竹分店'])
    expect(wrapper.text()).toContain('收不到驗證碼')
    expect(wrapper.text()).toContain('MITAKE_*')
  })

  it('renders nothing when coverage is complete or not loaded', () => {
    expect(mountWarning({ complete: true, branchesWithoutSms: [] }).find('.sms-warning').exists()).toBe(false)
    expect(mountWarning(null).find('.sms-warning').exists()).toBe(false)
  })
})
