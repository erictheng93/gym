// https://nuxt.com/docs/api/configuration/nuxt-config
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))

// Vendor chunk splitting for the client bundle only (vite.$client below).
// Applied to the server build too, it breaks Nuxt's inlined style chunks (Nuxt 4.7).
const manualChunks = (id: string) => {
  // Core Vue/Nuxt - loaded on every page
  if (id.includes('node_modules/vue') ||
      id.includes('node_modules/@vue') ||
      id.includes('node_modules/nuxt')) {
    return 'vue-core'
  }

  // Chart.js - Only loaded on dashboard/analytics pages
  if (id.includes('node_modules/chart.js') ||
      id.includes('node_modules/@kurkle')) {
    return 'chartjs-vendor'
  }

  // Sentry - Error tracking, can be loaded async
  if (id.includes('node_modules/@sentry')) {
    return 'sentry-vendor'
  }

  // Zod - Schema validation
  if (id.includes('node_modules/zod')) {
    return 'zod-vendor'
  }

  // QR scanning - Only loaded on check-in pages
  if (id.includes('node_modules/jsqr')) {
    return 'qr-vendor'
  }
}

export default defineNuxtConfig({
  compatibilityDate: '2024-12-01',
  devtools: { enabled: false },

  // Cloudflare Pages deployment
  nitro: {
    preset: 'cloudflare-pages'
  },

  // Extend from UI package layer
  extends: ['../../packages/ui'],

  modules: ['@vite-pwa/nuxt', '@nuxt/eslint'],

  hooks: {
    'build:manifest'(manifest) {
      for (const chunk of Object.values(manifest)) {
        if (chunk.file.includes('sentry-vendor.')) chunk.prefetch = false
      }
    }
  },

  // Vite aliases for proper path resolution
  alias: {
    '@shared': resolve(__dirname, '../../packages/shared'),
    '@ui': resolve(__dirname, '../../packages/ui'),
    '@test/setup': resolve(__dirname, '../../vitest.setup.ts')
  },

  // Auto-import utilities from shared package using aliases
  imports: {
    imports: [
      { from: '@shared/utils/formatters', name: 'formatDate' },
      { from: '@shared/utils/formatters', name: 'formatCurrency' },
      { from: '@shared/utils/formatters', name: 'formatNumber' },
      { from: '@shared/utils/formatters', name: 'formatPhone' },
      { from: '@shared/utils/formatters', name: 'formatRelativeTime' },
      { from: '@shared/utils/status-badges', name: 'getMemberStatusBadge' },
      { from: '@shared/utils/status-badges', name: 'getContractStatusBadge' },
      { from: '@shared/utils/status-badges', name: 'getPaymentStatusBadge' },
      { from: '@shared/utils/status-badges', name: 'getEmployeeStatusBadge' },
      { from: '@shared/utils/status-badges', name: 'getEmploymentTypeBadge' },
      { from: '@shared/utils/status-badges', name: 'getLeaveStatusBadge' },
      { from: '@shared/utils/status-badges', name: 'getStatusBadge' },
      // Branding composable
      { from: '@shared/composables/useBranding', name: 'useBranding' },
      { from: '@shared/composables/useBranding', name: 'DEFAULT_BRANDING' }
      // Note: Form validation utilities (useFormValidation, required, email, etc.)
      // are auto-imported via the UI layer (extends: ['../../packages/ui'])
    ]
  },

  devServer: {
    host: '0.0.0.0',
    port: Number(process.env.PORT) || 3001
  },

  css: ['~/assets/css/main.css'],

  runtimeConfig: {
    public: {
      // Backend API URL
      tenantSlug: process.env.TENANT_SLUG || '',
      apiBaseUrl: process.env.API_BASE_URL || 'http://localhost:8056',
      // API URL with /api prefix for composables (replaces old /gym prefix)
      apiUrl: (process.env.API_BASE_URL || 'http://localhost:8056') + '/api',
      // Sentry error tracking configuration
      sentryDsn: process.env.NUXT_PUBLIC_SENTRY_DSN || '',
      sentryEnvironment: process.env.NODE_ENV || 'development',
      // Google OAuth 2.0 configuration
      googleClientId: process.env.NUXT_PUBLIC_GOOGLE_CLIENT_ID || '',
      googleRedirectUri: process.env.NUXT_PUBLIC_GOOGLE_REDIRECT_URI || 'http://localhost:3001/settings/google-integration/callback',
      googleScopes: process.env.NUXT_PUBLIC_GOOGLE_SCOPES || 'https://www.googleapis.com/auth/spreadsheets,https://www.googleapis.com/auth/drive.file'
    }
  },

  // Security headers for production
  routeRules: {
    // Auth middleware runs in the browser. Only public pages have a stable SSR layout.
    '/login': { ssr: true },
    '/**': {
      ssr: false,
      headers: {
        'X-Frame-Options': 'DENY',
        'X-Content-Type-Options': 'nosniff',
        'X-XSS-Protection': '1; mode=block',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(self)',
        // CSP - Allow Backend API, Google APIs, Sentry
        'Content-Security-Policy': [
          "default-src 'self'",
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://accounts.google.com https://apis.google.com https://*.sentry.io",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com data:",
          "img-src 'self' data: blob: https:",
          "connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* wss://localhost:* ws://127.0.0.1:* wss://127.0.0.1:* https://*.sentry.io https://accounts.google.com https://www.googleapis.com https://sheets.googleapis.com" + (process.env.API_BASE_URL ? ` ${process.env.API_BASE_URL} ${process.env.API_BASE_URL.replace(/^http/, 'ws')}` : ''),
          "frame-src 'self' https://accounts.google.com",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'"
        ].join('; ')
      }
    }
  },


  app: {
    head: {
      title: '後台 · Gym Nexus',
      htmlAttrs: {
        lang: 'zh-TW'
      },
      // Critical inline script to prevent theme flash on hard refresh
      // This runs synchronously before CSS loads to set the correct theme attribute
      script: [
        // Shim for browsers without matchMedia or with legacy MediaQueryList (addListener only); @vite-pwa/nuxt and the theme code call them unguarded
        {
          innerHTML: `(function(){var w=window;if(typeof w.matchMedia!=='function'){w.matchMedia=function(q){return{matches:false,media:q,onchange:null,addListener:function(){},removeListener:function(){},addEventListener:function(){},removeEventListener:function(){},dispatchEvent:function(){return false}}};return}var o=w.matchMedia;w.matchMedia=function(q){var m=o.call(w,q);if(m&&typeof m.addEventListener!=='function'){m.addEventListener=function(t,f){if(t==='change'&&typeof m.addListener==='function')m.addListener(f)};m.removeEventListener=function(t,f){if(t==='change'&&typeof m.removeListener==='function')m.removeListener(f)}}return m}})()`,
          tagPosition: 'head'
        },
        {
          innerHTML: `(function(){try{var t=localStorage.getItem('gym-nexus-theme');if(t!=='dark'&&t!=='light')t='system';var r=t==='system'?(window.matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'):t;document.documentElement.setAttribute('data-theme',r);}catch(e){}})()`,
          tagPosition: 'head'
        }
      ],
      // Note: Critical CSS is now injected dynamically via server/plugins/branding.ts
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover' },
        { name: 'description', content: 'Gym Nexus - 智慧健身房管理系統' },
        { name: 'format-detection', content: 'telephone=no' },
        // PWA Meta Tags
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
        { name: 'apple-mobile-web-app-title', content: 'Gym Nexus' },
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'msapplication-TileColor', content: '#007aff' },
        { name: 'msapplication-tap-highlight', content: 'no' },
        // Theme Color (支援深色模式)
        { name: 'theme-color', media: '(prefers-color-scheme: light)', content: '#ffffff' },
        { name: 'theme-color', media: '(prefers-color-scheme: dark)', content: '#000000' }
      ],
      link: [
        { rel: 'icon', type: 'image/png', href: '/icons/favicon-32x32.png' },
        { rel: 'apple-touch-icon', href: '/icons/apple-touch-icon.png' },
        { rel: 'apple-touch-icon', sizes: '180x180', href: '/icons/apple-touch-icon-180x180.png' }
      ]
    },
    pageTransition: { name: 'page', mode: 'out-in' }
  },

  // PWA 配置 - 在开发环境禁用以避免 KV 限制问题
  pwa: {
    registerType: 'autoUpdate',
    disable: process.env.NODE_ENV === 'development', // 开发环境禁用 PWA
    manifest: {
      name: 'Gym Nexus - 智慧健身房管理系統',
      short_name: 'Gym Nexus',
      description: '多據點健身房會員管理、預約課程、電子合約系統',
      lang: 'zh-TW',
      theme_color: '#007aff',
      background_color: '#ffffff',
      display: 'standalone',
      orientation: 'portrait',
      start_url: '/',
      scope: '/',
      icons: [
        {
          src: '/icons/icon-72x72.png',
          sizes: '72x72',
          type: 'image/png'
        },
        {
          src: '/icons/icon-96x96.png',
          sizes: '96x96',
          type: 'image/png'
        },
        {
          src: '/icons/icon-128x128.png',
          sizes: '128x128',
          type: 'image/png'
        },
        {
          src: '/icons/icon-144x144.png',
          sizes: '144x144',
          type: 'image/png'
        },
        {
          src: '/icons/icon-152x152.png',
          sizes: '152x152',
          type: 'image/png'
        },
        {
          src: '/icons/icon-192x192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any'
        },
        {
          src: '/icons/icon-384x384.png',
          sizes: '384x384',
          type: 'image/png'
        },
        {
          src: '/icons/icon-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any'
        },
        {
          src: '/icons/maskable-icon-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable'
        }
      ]
    },
    generateSW: {
      // 預快取靜態資源
      globIgnores: ['**/sentry-vendor.*.js'],
      globPatterns: ['**/*.{js,css,html,png,svg,ico,woff2}'],
      // 執行時快取策略
      runtimeCaching: [
        {
          urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
          handler: 'NetworkOnly',
        },
        {
          // 圖片快取策略 - Cache First
          urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp)$/i,
          handler: 'CacheFirst',
          options: {
            cacheName: 'image-cache',
            expiration: {
              maxEntries: 50,
              maxAgeSeconds: 60 * 60 * 24 * 30 // 30 天
            }
          }
        },
        {
          // 字體快取策略
          urlPattern: /\.(?:woff|woff2|ttf|otf|eot)$/i,
          handler: 'CacheFirst',
          options: {
            cacheName: 'font-cache',
            expiration: {
              maxEntries: 20,
              maxAgeSeconds: 60 * 60 * 24 * 365 // 1 年
            }
          }
        }
      ],
      // 離線回退
      navigateFallback: '/',
      navigateFallbackDenylist: [/^\/api\//]
    },
    client: {
      installPrompt: false,
      periodicSyncForUpdates: 3600 // 每小時檢查更新
    },
    devOptions: {
      enabled: false,
      type: 'module'
    }
  },

  typescript: { strict: true },

  // Ignore test files and test-setup.ts in nuxt build (they're validated by vitest)
  ignore: [
    '**/*.test.ts',
    '**/*.test.tsx',
    '**/*.spec.ts',
    '**/*.spec.tsx',
    '**/test-setup.ts'
  ],

  // Vite configuration to fix Windows path issues with non-ASCII characters
  vite: {
    $client: {
      build: {
        rollupOptions: {
          output: {
            manualChunks,
            chunkFileNames: chunk => chunk.name === 'sentry-vendor' ? '_nuxt/sentry-vendor.[hash].js' : '_nuxt/[hash].js',
          },
        },
      },
    },
    server: {
      fs: {
        strict: false,
        allow: ['..']
      }
    },
    build: {
      // Optimize chunk splitting for better caching and loading performance
      // Increase chunk size warning limit slightly (optional, for known large vendors)
      chunkSizeWarningLimit: 550
    },
    plugins: [
      {
        name: 'fix-windows-nuxt-paths',
        configureServer(server) {
          // Add middleware to redirect /_nuxt/C:/ to /_nuxt/@fs/C:/
          server.middlewares.use((req, res, next) => {
            if (req.url && req.url.startsWith('/_nuxt/') && /^\/_nuxt\/[A-Za-z](%3A|:)/.test(req.url)) {
              const newUrl = req.url.replace('/_nuxt/', '/_nuxt/@fs/')
              res.writeHead(302, { Location: newUrl })
              res.end()
              return
            }
            next()
          })
        }
      }
    ]
  }
})
