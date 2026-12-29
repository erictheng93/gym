import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { ApiBranch } from '~/composables/useBranches'
import OtherBranchesField from './OtherBranchesField.vue'

const branches = ['甲', '乙', '丙', '丁'].map((name, i) => ({
  id: name, name, status: i > 1 ? 'archived' : 'published'
})) as ApiBranch[]

describe('OtherBranchesField', () => {
  it('labels each option and only includes archived branches already selected', async () => {
    const page = mount(OtherBranchesField, { props: { branches, mainBranchId: '甲', modelValue: ['丙'] } })
    const labels = page.findAll('label')
    expect(labels.map(l => l.text())).toEqual(['乙', '丙（已封存）'])
    await labels[0]!.get('input').setValue(true)
    await labels[1]!.get('input').setValue(false)
    expect(page.emitted('update:modelValue')).toEqual([[['丙', '乙']], [['乙']]])
  })

  it('explains an empty list', () => {
    const page = mount(OtherBranchesField, { props: { branches: branches.slice(1), mainBranchId: '乙', modelValue: [] } })
    expect(page.text()).toContain('沒有其他分店')
  })
})
