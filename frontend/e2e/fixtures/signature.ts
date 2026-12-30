import type { Page } from '@playwright/test'

export async function signPad(page: Page, index: number) {
  const canvas = page.locator('canvas').nth(index)
  await canvas.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + 20, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 50, box.y + 20, { steps: 5 })
  await page.mouse.move(box.x + 95, box.y + 55, { steps: 5 })
  await page.mouse.up()
}
