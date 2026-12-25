// UI Package Nuxt Layer Configuration: applies to all three apps
import { fileURLToPath } from 'node:url'

// Inter and Noto Sans TC, for devices without Apple's system fonts. A stylesheet added by script does not hold up the first paint.
const fontScript = `(function(){if(/Mac|iPhone|iPad|iPod/.test(navigator.platform))return;var l=document.createElement('link');l.rel='stylesheet';l.href='https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400..800&family=Noto+Sans+TC:wght@400;500;600;700&display=swap';document.head.appendChild(l)})()`

export default defineNuxtConfig({
  app: {
    head: {
      script: [{ innerHTML: fontScript, tagPosition: 'head' }]
    }
  },

  // The launch screen of each app.vue, already in the HTML of client-rendered pages; branding-ssr.ts fills in the gym's name
  spaLoadingTemplate: fileURLToPath(new URL('./launch-screen.html', import.meta.url)),

  hooks: {
    'build:manifest'(manifest) {
      // The session check and the layout are lazy chunks that Nuxt asks for one after the other; fetch both with the entry instead
      const first = Object.keys(manifest).filter(key => /(middleware\/auth\.ts|layouts\/default\.vue)$/.test(key))
      const entry = Object.values(manifest).find(chunk => chunk.isEntry)
      if (entry) entry.imports = [...(entry.imports ?? []), ...first]
    }
  },

  // Auto-import components from this layer
  components: [
    {
      path: './components',
      pathPrefix: false,
      prefix: ''
    }
  ],

  // Auto-import composables
  imports: {
    dirs: ['./composables']
  }
})
