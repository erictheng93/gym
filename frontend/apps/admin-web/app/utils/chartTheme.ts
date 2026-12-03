/**
 * Chart.js theming helpers: colours come from CSS variables at call time so dark mode works.
 * Charts are built imperatively, so re-render them when the theme changes (see onThemeChange).
 */
import type { ChartOptions, Chart, ScriptableContext } from 'chart.js'
import { onMounted, onUnmounted } from 'vue'

export const cssVar = (name: string, fallback: string): string => {
  if (typeof window === 'undefined') return fallback
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

export const chartColors = () => ({
  primary: cssVar('--color-accent', '#007aff'),
  success: cssVar('--color-success', '#34c759'),
  warning: cssVar('--color-warning', '#ff9500'),
  error: cssVar('--color-error', '#ff3b30'),
  purple: cssVar('--color-purple', '#af52de'),
  text: cssVar('--color-text-secondary', '#6c6c70'),
  muted: cssVar('--color-text-tertiary', '#8e8e93'),
  grid: cssVar('--color-border', 'rgba(60,60,67,0.08)'),
  surface: cssVar('--color-bg-primary', '#ffffff')
})

/** Hex/rgb colour to rgba with the given alpha (falls back to the input when unparsable). */
export const withAlpha = (color: string, alpha: number): string => {
  const hex = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hex) {
    let h = hex[1]!
    if (h.length === 3) h = h.split('').map(c => c + c).join('')
    const n = parseInt(h, 16)
    return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
  }
  const rgb = color.match(/rgba?\(([^)]+)\)/)
  if (rgb) {
    const [r, g, b] = rgb[1]!.split(',').map(s => s.trim())
    return `rgba(${r}, ${g}, ${b}, ${alpha})`
  }
  return color
}

/** Vertical gradient for area fills; use as `backgroundColor: areaFill(color)` with `fill: true`. */
export const areaFill = (color: string, top = 0.28) => (ctx: ScriptableContext<'line'>) => {
  const { chart } = ctx
  const area = chart.chartArea
  if (!area) return withAlpha(color, top)
  const g = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom)
  g.addColorStop(0, withAlpha(color, top))
  g.addColorStop(1, withAlpha(color, 0))
  return g
}

/** Shared soft style: hairline y gridlines only, no axis borders, muted 12px ticks, no legend. */
export const softChartOptions = (extra: ChartOptions<any> = {}): ChartOptions<any> => {
  const c = chartColors()
  const font = { size: 12, family: 'inherit' }
  const base: ChartOptions<any> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 350, easing: 'easeOutQuart' },
    layout: { padding: { top: 18 } },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: cssVar('--color-text-primary', '#1c1c1e'),
        titleColor: '#fff',
        bodyColor: '#fff',
        cornerRadius: 12,
        padding: 10,
        displayColors: false
      }
    },
    scales: {
      x: { grid: { display: false }, border: { display: false }, ticks: { color: c.text, font } },
      y: {
        grid: { color: c.grid },
        border: { display: false },
        ticks: { color: c.text, font, maxTicksLimit: 4 }
      }
    }
  }
  return {
    ...base,
    ...extra,
    plugins: { ...base.plugins, ...extra.plugins },
    scales: {
      x: { ...base.scales!.x, ...(extra.scales as any)?.x },
      y: { ...base.scales!.y, ...(extra.scales as any)?.y }
    }
  }
}

/** Rounded bar dataset defaults. */
export const roundedBar = (radius = 10) => ({ borderRadius: radius, borderSkipped: false as const, maxBarThickness: 36 })

/**
 * Inline plugin: draws the value above each bar / the last line point (direct labels, no extra dependency).
 * Pass per chart: `plugins: [valueLabels(v => formatted)]`.
 */
export const valueLabels = (
  format: (v: number) => string,
  onlyLast = false,
  /** Label colour, or per-point colour by index (e.g. light labels on an ink card) */
  color: string | ((index: number) => string) = chartColors().text
) => ({
  id: 'valueLabels',
  afterDatasetsDraw(chart: Chart) {
    const { ctx } = chart
    chart.data.datasets.forEach((ds, di) => {
      const meta = chart.getDatasetMeta(di)
      if (meta.hidden) return
      meta.data.forEach((el, i) => {
        if (onlyLast && i !== meta.data.length - 1) return
        const v = Number(ds.data[i])
        if (!Number.isFinite(v)) return
        const horizontal = (chart.options as any).indexAxis === 'y'
        ctx.save()
        ctx.fillStyle = typeof color === 'function' ? color(i) : color
        ctx.font = '600 12px sans-serif'
        ctx.textAlign = horizontal ? 'left' : 'center'
        ctx.textBaseline = horizontal ? 'middle' : 'bottom'
        const { x, y } = el.getProps(['x', 'y'], true) as { x: number, y: number }
        ctx.fillText(format(v), horizontal ? x + 8 : x, horizontal ? y : y - 8)
        ctx.restore()
      })
    })
  }
})

/**
 * Call `redraw` whenever the theme flips (data-theme / class on <html>). Use in <script setup>;
 * it observes after mount and disconnects on unmount.
 */
export const onThemeChange = (redraw: () => void) => {
  let observer: MutationObserver | null = null
  onMounted(() => {
    observer = new MutationObserver(redraw)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
  })
  onUnmounted(() => observer?.disconnect())
}
