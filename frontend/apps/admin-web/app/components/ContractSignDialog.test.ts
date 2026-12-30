import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import Dialog from './ContractSignDialog.vue'

const getContractTerms = vi.fn()
const signContract = vi.fn()
const updateMember = vi.fn()
const terms = { digest: 'abc', version: 2, name: '測試範本', summary: [{ label: '合約金額', value: 'NT$ 500' }], text: '<b>條款</b>\n第二段' }
const adult = { terms, guardianRequired: false }
const pad = defineComponent({
  emits: ['update:modelValue'],
  setup() { return { ink: ref('') } },
  template: `<button class="pad" @click="ink += '筆'; $emit('update:modelValue', ink)">{{ ink }}</button>`
})
const modal = defineComponent({ props: { dismissible: Boolean }, template: '<section><slot/><slot name="footer"/></section>' })
beforeEach(() => {
  vi.stubGlobal('useContracts', () => ({ getContractTerms, signContract }))
  vi.stubGlobal('useMembers', () => ({ updateMember }))
  vi.stubGlobal('useAuth', () => ({ user: ref({ role: 'admin' }) }))
  getContractTerms.mockReset().mockResolvedValue(adult)
  signContract.mockReset().mockResolvedValue({ ok: true })
  updateMember.mockReset().mockResolvedValue({})
})

async function open(guardianRequired: boolean | null = false, missing = false) {
  getContractTerms.mockResolvedValueOnce({ terms: missing ? null : terms, guardianRequired })
  const w = mount(Dialog, {
    props: { contractId: 'c', memberId: 'm' },
    global: { components: { AppModal: modal, SignaturePad: pad }, stubs: { NuxtLink: true } }
  })
  await flushPromises()
  const pads = () => w.findAll('.pad')
  const save = () => w.get('[data-testid=save-signature]')
  const fill = async () => {
    await w.get('input[type=checkbox]').setValue(true)
    for (const p of pads()) await p.trigger('click')
  }
  return { w, pads, fill, save }
}

it('shows the literal terms and summary, requiring consent before sending only the adult signatures', async () => {
  const { w, pads, save } = await open()
  expect(w.get('.terms').element.textContent).toBe(terms.text)
  expect(w.find('b').exists()).toBe(false)
  expect(w.text()).toContain('NT$ 500')
  expect(w.findComponent(modal).props('dismissible')).toBe(false)
  expect(pads()).toHaveLength(2)
  expect(w.find('input[type=tel]').exists()).toBe(false)
  for (const p of pads()) await p.trigger('click')
  expect(save().attributes('disabled')).toBeDefined()
  await w.get('input[type=checkbox]').setValue(true)
  await save().trigger('click')
  await flushPromises()
  expect(signContract).toHaveBeenCalledWith('c', { image: '筆', representativeImage: '筆', termsAccepted: true, termsDigest: 'abc' })
  expect(w.emitted('signed')).toHaveLength(1)
})

it('requires the guardian name, phone and third signature for a minor', async () => {
  const { w, pads, fill, save } = await open(true)
  expect(pads()).toHaveLength(3)
  await fill()
  expect(save().attributes('disabled')).toBeDefined()
  await w.get('input[type=text]').setValue('王小姐')
  expect(save().attributes('disabled')).toBeDefined()
  await w.get('input[type=tel]').setValue('0912345678')
  expect(save().attributes('disabled')).toBeUndefined()
  await save().trigger('click')
  expect(signContract).toHaveBeenCalledWith('c', expect.objectContaining({ guardian: { name: '王小姐', phone: '0912345678', image: '筆' } }))
})

it('updates a missing birthday in place and rereads the terms before showing pads', async () => {
  const { w, pads } = await open(null)
  expect(pads()).toHaveLength(0)
  await w.get('input[type=date]').setValue('1990-01-01')
  await w.get('form').trigger('submit')
  await flushPromises()
  expect(updateMember).toHaveBeenCalledWith('m', { birthday: '1990-01-01' })
  expect(getContractTerms).toHaveBeenCalledTimes(2)
  expect(pads()).toHaveLength(2)
})

it('links admins to settings if terms are missing', async () => {
  const { w, pads } = await open(false, true)
  expect(pads()).toHaveLength(0)
  expect(w.text()).toContain('尚未設定合約範本')
  expect(w.get('nuxt-link-stub').attributes('to')).toBe('/admin/contract-templates')
})

it.each([true, false])('remounts the pads on changed consent (guardian change: %s)', async guardian => {
  const { w, pads, fill, save } = await open()
  await fill()
  signContract.mockResolvedValueOnce({ ok: false, status: guardian ? 400 : 409, error: '請重新閱讀' })
  getContractTerms.mockResolvedValueOnce(guardian ? { terms, guardianRequired: true } : { ...adult, terms: { ...terms, digest: 'new' } })
  await save().trigger('click')
  await flushPromises()
  expect(w.text()).toContain('請重新閱讀')
  expect(w.get('input[type=checkbox]').element).toHaveProperty('checked', false)
  expect(pads()).toHaveLength(guardian ? 3 : 2)
  for (const p of pads()) expect(p.text()).toBe('')
  expect(save().attributes('disabled')).toBeDefined()
  await w.get('input[type=checkbox]').setValue(true)
  if (guardian) {
    await w.get('input[type=text]').setValue('王小姐')
    await w.get('input[type=tel]').setValue('0912345678')
    await pads()[1]!.trigger('click') // A missing guardian signature must not mask reused signatures.
  }
  expect(save().attributes('disabled')).toBeDefined()
})

it.each([400, 409, 503, 0])('retains all ink for a retry after %i with unchanged terms', async status => {
  const { w, pads, fill, save } = await open()
  await fill()
  signContract.mockResolvedValueOnce({ ok: false, status, error: '請重試' })
  await save().trigger('click')
  await flushPromises()
  expect(w.text()).toContain('請重試')
  expect(getContractTerms).toHaveBeenCalledTimes([400, 409].includes(status) ? 2 : 1)
  for (const p of pads()) expect(p.text()).toBe('筆')
  await save().trigger('click')
  await flushPromises()
  expect(w.emitted('signed')).toHaveLength(1)
})

it('blocks duplicate submissions and cancellation during upload', async () => {
  const { w, fill, save } = await open()
  await fill()
  signContract.mockReturnValueOnce(new Promise(() => {}))
  await Promise.all([save().trigger('click'), save().trigger('click')])
  expect(signContract).toHaveBeenCalledTimes(1)
  expect(w.findAll('button').find(b => b.text() === '取消')!.attributes('disabled')).toBeDefined()
})
