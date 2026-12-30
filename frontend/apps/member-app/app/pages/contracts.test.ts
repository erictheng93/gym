import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import * as Vue from 'vue'
import ContractsPage from './contracts.vue'

for (const [name, value] of Object.entries(Vue)) vi.stubGlobal(name, value)
vi.stubGlobal('definePageMeta', () => {})
const contract = {
  id: 'c1', contractNo: 'C2026000001', status: 'ACTIVE', startDate: '2026-12-01', endDate: '2027-12-01', remainingCounts: 5, totalCounts: 10,
  totalAmount: 10000, paidAmount: 4000, paymentStatus: 'PARTIAL', displayPaymentStatus: 'PARTIAL', planName: '10 堂', planType: 'COUNT_BASED', hasSignedPdf: false
}
const contracts = Vue.ref<object[]>([])
vi.stubGlobal('useMemberContracts', () => ({
  contracts, isLoading: Vue.ref(false), fetchContracts: vi.fn(), downloadSignedPdf: vi.fn()
}))
vi.stubGlobal('useApiError', () => ({ handleError: vi.fn() }))

it('labels a contract closed by a write-off as settled', async () => {
  contracts.value = [contract, { ...contract, id: 'c2', displayPaymentStatus: 'SETTLED' }]
  const page = mount(ContractsPage, { global: { stubs: { NuxtLink: true } } })
  await flushPromises()
  expect(page.findAll('.kv .badge, .c2__grid .badge').map(badge => [badge.text(), badge.classes('badge-success')]))
    .toEqual([['部分付款', false], ['已結清', true]])
})

it('calls the period of a class pack the refund period, of a membership the validity', async () => {
  contracts.value = [contract, { ...contract, id: 'c2', planType: 'TIME_BASED' }]
  const page = mount(ContractsPage, { global: { stubs: { NuxtLink: true } } })
  await flushPromises()
  expect(page.get('.kv').text()).toContain('可退費期間')
  expect(page.get('.c2__grid').text()).toContain('有效期間')
})
