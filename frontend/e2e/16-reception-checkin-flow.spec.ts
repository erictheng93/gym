import { test, expect } from '@playwright/test'
import { login, goto, TEST_USERS } from './fixtures/auth'
import { TestEnv } from './config/test-env'

test.use({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  permissions: ['camera'],
})

/**
 * Front-desk member check-in: search → select → preview contract.
 * Read-only on purpose: it stops before 確認入場 so reruns do not depend on
 * whether the member already checked in today.
 * Seed data: 趙小明 (MEM001) has an ACTIVE contract; which CON number it gets
 * depends on seed insert order, so only the format is asserted.
 */
test.describe('前台會員入場簽到流程', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, TEST_USERS.admin)
    await goto(page, '/checkin')
  })

  test('顯示搜尋欄與今日入場紀錄', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 1, name: '會員入場' })).toBeVisible()
    await expect(page.getByRole('textbox', { name: /搜尋會員/ })).toBeVisible()
    await expect(page.getByRole('heading', { name: '今日入場紀錄' })).toBeVisible()
  })

  test('搜尋會員後預覽有效合約並可入場', async ({ page }) => {
    await page.getByRole('textbox', { name: /搜尋會員/ }).fill('+886 911-111-111')

    const result = page.getByRole('button', { name: /趙小明/ }).first()
    await expect(result).toBeVisible({ timeout: TestEnv.timeouts.default })
    await result.click()

    const preview = page.locator('.selected-preview')
    await expect(preview.getByRole('heading', { name: '趙小明' })).toBeVisible()
    await expect(preview.getByText('MEM001')).toBeVisible()
    await expect(preview.locator('.contract-info')).toContainText(/CON\d{6}/)
    await expect(preview.getByRole('button', { name: /確認入場|今日已入場/ })).toBeVisible()
  })
})

test('開啟鏡頭後顯示即時影像，關閉後釋放鏡頭', async ({ page }) => {
  await login(page, TEST_USERS.admin)
  await goto(page, '/checkin')
  await page.getByRole('button', { name: 'QR Code', exact: true }).click()
  const video = page.locator('.qr-scanner video')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.videoWidth), { timeout: TestEnv.timeouts.default }).toBeGreaterThan(0)
  const track = await video.evaluateHandle((element: HTMLVideoElement) => (element.srcObject as MediaStream).getVideoTracks()[0]!)
  await page.locator('.qr-scanner').getByRole('button', { name: '關閉' }).click()
  expect(await track.evaluate(camera => camera.readyState)).toBe('ended')
})
