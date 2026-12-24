import { type Page, expect } from '@playwright/test'
import { goto } from './auth'

/** Runs in the page: every visible text node whose contrast against its solid background is below WCAG AA. */
export function audit() {
  const parse = (c: string) => { const m = c.match(/[\d.]+/g); return m ? [+m[0], +m[1], +m[2], m[3] === undefined ? 1 : +m[3]] : null }
  const lum = ([r, g, b]: number[]) => { const f = (v: number) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b) }
  const over = (t: number[], b: number[]) => [0, 1, 2].map(i => t[i] * t[3] + b[i] * (1 - t[3])).concat(1)
  const bgOf = (el: Element) => { // composite ancestor backgrounds; gradient/image => unknown
    const stack = []
    for (let e: Element | null = el; e; e = e.parentElement) {
      const s = getComputedStyle(e)
      if (s.backgroundImage !== 'none') return { unknown: s.backgroundImage.slice(0, 60) }
      const c = parse(s.backgroundColor); if (c && c[3] > 0) { stack.push(c); if (c[3] === 1) break }
    }
    let bg = parse(getComputedStyle(document.documentElement).colorScheme.includes('dark') ? 'rgb(0,0,0)' : 'rgb(255,255,255)')
    for (const c of stack.reverse()) bg = over(c, bg)
    return { bg }
  }
  const out: string[] = [], seen = new Set<Element>()
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n: Node | null; (n = w.nextNode());) {
    const t = (n.textContent ?? '').trim(); const el = n.parentElement
    if (!t || !el || seen.has(el)) continue; seen.add(el)
    const r = el.getBoundingClientRect(); const s = getComputedStyle(el)
    if (!r.width || !r.height || s.visibility === 'hidden' || +s.opacity === 0 || el.closest('.sr-only,[aria-hidden="true"]')) continue
    const b = bgOf(el); const fgc = parse(s.color); if (!fgc) continue
    if (b.unknown) continue // shortcut: text over gradients and images is not measured, add axe-core if that coverage is needed
    const fg = over(fgc, b.bg); const a = lum(fg), c = lum(b.bg); const ratio = (Math.max(a, c) + .05) / (Math.min(a, c) + .05)
    const px = parseFloat(s.fontSize), big = px >= 24 || (px >= 18.66 && +s.fontWeight >= 700)
    if (ratio < (big ? 3 : 4.5) && !el.closest(':disabled,[aria-disabled="true"]')) out.push(`${t.slice(0, 16)} .${el.className} ${s.color} on rgb(${b.bg.slice(0, 3).map(Math.round)}) = ${ratio.toFixed(2)}`)
  }
  return out
}

/** Assert no text on the given pages falls below WCAG AA (4.5:1, or 3:1 for large text). */
export async function expectReadable(page: Page, paths: string[]) {
  for (const path of paths) {
    await goto(page, path)
    await page.waitForLoadState('networkidle')
    await expect(page, 'redirected: the page under audit never rendered').toHaveURL(path)
    expect(await page.evaluate(audit), `low-contrast text on ${path}`).toEqual([])
  }
}
