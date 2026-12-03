// Renders every <template data-side="before|after"> inside a .compare block into its own iframe,
// so current CSS and proposed CSS never collide. Usage in a comparison file:
//   <section class="compare" data-app="admin|member|coach" data-device="desktop|mobile"> ...
//     <template data-side="before"><style>/* page scoped CSS today */</style> markup </template>
//     <template data-side="after"><style>/* proposed page CSS */</style> markup </template>
(() => {
  const here = document.currentScript.src.replace(/compare\.js.*$/, '')
  const WIDTH = { desktop: 1180, mobile: 390 }
  const sheets = {
    before: { admin: 'before-admin.css', member: 'before-member.css', coach: 'before-coach.css' },
    after: { admin: 'after.css', member: 'after.css', coach: 'after.css' },
  }

  function fit(frame, viewport, width) {
    const doc = frame.contentDocument
    if (!doc || !doc.documentElement) return
    const scale = Math.min(1, viewport.clientWidth / width)
    if (!doc.body) return
    // body height, not documentElement.scrollHeight: the latter never shrinks below the iframe's own height
    const h = Math.ceil(doc.body.getBoundingClientRect().height)
    frame.style.width = width + 'px'
    frame.style.height = h + 'px'
    frame.style.transform = `scale(${scale})`
    viewport.style.height = Math.ceil(h * scale) + 'px'
  }

  document.querySelectorAll('.compare').forEach((cmp) => {
    const app = cmp.dataset.app || 'admin'
    const device = cmp.dataset.device || (app === 'admin' ? 'desktop' : 'mobile')
    const width = +cmp.dataset.width || WIDTH[device]
    const row = document.createElement('div')
    row.className = 'compare__row compare__row--' + device
    cmp.appendChild(row)

    cmp.querySelectorAll('template[data-side]').forEach((tpl) => {
      const side = tpl.dataset.side
      const fig = document.createElement('figure')
      fig.className = 'pane pane--' + side
      fig.innerHTML = `<figcaption>${side === 'before' ? '現況 Before' : '優化 After'}</figcaption><div class="viewport"></div>`
      const viewport = fig.querySelector('.viewport')
      const frame = document.createElement('iframe')
      frame.title = `${cmp.dataset.route || ''} ${side}`
      // Member app ships dark by default today; the before pane shows that default.
      const htmlClass = side === 'before' && app === 'member' ? 'theme-dark' : ''
      frame.style.width = width + 'px'
      frame.srcdoc = `<!doctype html><html lang="zh-Hant" class="${htmlClass}"><head><meta charset="utf-8">
<meta name="viewport" content="width=${width}">
<link rel="stylesheet" href="${here}${sheets[side][app]}">
<style>html,body{overflow:hidden}body{min-height:${device === 'mobile' ? 844 : 640}px;display:flow-root}</style></head>
<body class="frame frame--${device}">${tpl.innerHTML}</body></html>`
      frame.addEventListener('load', () => {
        const doc = frame.contentDocument
        fit(frame, viewport, width)
        doc.fonts && doc.fonts.ready.then(() => fit(frame, viewport, width))
        setTimeout(() => fit(frame, viewport, width), 600)
        new ResizeObserver(() => fit(frame, viewport, width)).observe(viewport)
      })
      viewport.appendChild(frame)
      row.appendChild(fig)
    })

    const toggle = cmp.querySelector('.compare__stack')
    toggle && toggle.addEventListener('click', () => cmp.classList.toggle('is-stacked'))
  })
})()
