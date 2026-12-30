import { randomInt } from 'node:crypto'
import { test, expect } from '@playwright/test'
import { addDays, localToday } from '../../backend/src/utils/report-dates'
import { backdateReview } from '../../backend/tests/e2e-contract-review-fixture'
import { goto, login } from './fixtures/auth'
import { apiData, apiOrigin, staffOrigin } from './fixtures/api'

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

test('collects payment, signs, activates, pauses, renews, transfers and checks in without deducting a class count', async ({ page }) => {
  test.setTimeout(90_000)
  await login(page)
  const api = page.request
  const get = <T>(path: string) => apiData<T>(api, path)
  const post = <T>(path: string, data?: object, status = 200) => apiData<T>(api, path, { method: 'POST', data }, status)
  const suffix = crypto.randomUUID().slice(0, 8)
  const today = localToday()
  const endDate = addDays(today, 60)
  const { employee } = await get<{ employee: { branchId: string } }>('/auth/me')
  const branchId = employee.branchId

  const addMember = async (label: string) => {
    const fullName = `${label} ${suffix}`
    const member = await post<{ id: string }>('/members', {
      branchId, fullName, birthday: '1990-02-01', phone: `09${randomInt(10_000_000, 100_000_000)}`, status: 'EXPIRED',
    }, 201)
    expect(member).toMatchObject({ fullName, branchId, status: 'EXPIRED', joinDate: today })
    return { id: member.id, fullName }
  }

  const member = await addMember('營收會員')
  const recipient = await addMember('受讓會員')
  const plan = await post<{ id: string; classCounts: number; daysPerCount: number }>('/membership-plans', {
    name: `營收驗收 ${suffix}`, code: `E2E-${suffix}`, branchId, planType: 'COUNT_BASED',
    classCounts: 10, price: 5000, allowPause: true, allowTransfer: true,
  }, 201)
  const draft = await post<{ id: string }>('/contracts', {
    memberId: member.id, planId: plan.id, branchId, startDate: today, endDate, totalAmount: 5000,
  }, 201)
  const path = `/contracts/${draft.id}`
  const detail = async (id: string) => (await get<{ contract: object }>(`/contracts/${id}`)).contract
  const terms = { startDate: today, endDate, originalEndDate: endDate, totalAmount: '5000.00', remainingCounts: 10 }
  expect(draft).toMatchObject({ ...terms, status: 'DRAFT', paidAmount: '0.00', paymentStatus: 'UNPAID', signDate: today })

  const unsigned = await api.post(`${apiOrigin}/api${path}/activate`, { headers: { Origin: staffOrigin } })
  expect(unsigned.status()).toBe(400)
  expect(await detail(draft.id)).toMatchObject({ status: 'DRAFT', digitalSignature: null })

  await backdateReview(draft.id)
  const { terms: { digest } } = await get<{ terms: { digest: string } }>(`${path}/terms`)
  const signed = await post<{ digitalSignature: string }>(`${path}/signature`, {
    image: png, representativeImage: png, termsAccepted: true, termsDigest: digest,
  })
  expect(signed).toMatchObject({ ...terms, status: 'DRAFT', termsAccepted: true, digitalSignature: expect.any(String) })
  const { signatureUrl } = await get<{ signatureUrl: string }>(path)
  expect(signatureUrl).toEqual(expect.any(String))
  const storedPng = await api.get(signatureUrl)
  expect(storedPng.ok()).toBe(true)
  expect((await storedPng.body()).toString('base64')).toBe(png.split(',')[1])

  expect(await post(`${path}/activate`)).toMatchObject({ ...terms, status: 'ACTIVE', paidAmount: '0.00',
    paymentStatus: 'UNPAID', digitalSignature: signed.digitalSignature })
  expect(await get(`/members/${member.id}`)).toMatchObject({ status: 'ACTIVE' })

  for (const [amount, paidAmount, paymentStatus] of [[2000, '2000.00', 'PARTIAL'], [3000, '5000.00', 'PAID']] as const) {
    const payment = await post<{ paymentDate: string }>('/payments', {
      memberId: member.id, contractId: draft.id, branchId, amount, paymentMethod: 'CASH', paymentDate: today,
    }, 201)
    expect(payment).toMatchObject({ amount: amount.toFixed(2), contractId: draft.id, type: 'INCOME', status: 'COMPLETED' })
    expect(localToday(new Date(payment.paymentDate))).toBe(today)
    expect(await detail(draft.id)).toMatchObject({ ...terms, status: 'ACTIVE', paidAmount, paymentStatus })
  }

  expect(await post(`${path}/pause`, { startDate: today, endDate: addDays(today, 7) })).toMatchObject({
    ...terms, endDate: addDays(endDate, 7), status: 'PAUSED', paidAmount: '5000.00',
  })
  expect(await post(`${path}/resume`)).toMatchObject({ ...terms, status: 'ACTIVE', paidAmount: '5000.00' })

  const renewalStart = addDays(endDate, 1)
  const renewalEnd = addDays(renewalStart, plan.classCounts * plan.daysPerCount)
  expect(await post(`${path}/renew`, undefined, 201)).toMatchObject({
    ...terms, memberId: member.id, status: 'DRAFT', startDate: renewalStart,
    endDate: renewalEnd, originalEndDate: renewalEnd,
    paidAmount: '0.00', paymentStatus: 'UNPAID',
  })
  expect(await detail(draft.id)).toMatchObject({ ...terms, status: 'ACTIVE' })

  const transfer = await post<{ contract: { id: string } }>(`${path}/transfer`, {
    toMemberId: recipient.id, fee: 300, paymentMethod: 'CASH',
  }, 201)
  expect(transfer).toMatchObject({
    original: { ...terms, status: 'TRANSFERRED', paidAmount: '5000.00' },
    contract: { ...terms, status: 'ACTIVE', memberId: recipient.id, transferredFromContractId: draft.id,
      totalAmount: '0.00', paidAmount: '300.00', paymentStatus: 'PAID' },
    fee: { amount: '300.00', type: 'INCOME', status: 'COMPLETED' },
  })

  await goto(page, '/checkin')
  await page.getByRole('textbox', { name: /搜尋會員/ }).fill(recipient.fullName)
  await page.getByRole('button', { name: new RegExp(recipient.fullName) }).click()
  const checkInPromise = page.waitForResponse(r => r.url().endsWith('/api/check-ins') && r.request().method() === 'POST')
  await page.getByRole('button', { name: '確認入場' }).click()
  const response = await checkInPromise
  expect(response.status()).toBe(201)
  const checkIn = await response.json()
  expect(checkIn).toMatchObject({ success: true, data: {
    memberId: recipient.id, branchId, contractId: transfer.contract.id,
    contract: { countDeducted: false, remainingCounts: 10 },
  } })
  expect(localToday(new Date(checkIn.data.checkInTime))).toBe(today)
  await expect(page.getByText('剩餘 10 堂')).toBeVisible()
  expect(await detail(transfer.contract.id)).toMatchObject({ status: 'ACTIVE', endDate, remainingCounts: 10, paidAmount: '300.00' })
})
