import { appendFile } from 'node:fs/promises'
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

  // Sentry - Error tracking, can be loaded async
  if (id.includes('node_modules/@sentry')) {
    return 'sentry-vendor'
  }

  // Zod - Schema validation
  if (id.includes('node_modules/zod')) {
    return 'zod-vendor'
  }

  // QR scanning
  if (id.includes('node_modules/jsqr')) {
    return 'qr-vendor'
  }
}

export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },

  // Extend from UI package layer (統一架構)
  extends: ['../../packages/ui'],

  modules: ['@vite-pwa/nuxt'],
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
    '@ui': resolve(__dirname, '../../packages/ui')
  },

  // Auto-import utilities from shared package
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
      { from: '@shared/utils/status-badges', name: 'getStatusBadge' },
      // Branding composable
      { from: '@shared/composables/useBranding', name: 'useBranding' },
      { from: '@shared/composables/useBranding', name: 'DEFAULT_BRANDING' }
    ]
  },

  devServer: {
    host: '0.0.0.0',
    port: Number(process.env.PORT) || 3002
  },

  css: ['~/assets/css/main.css'],

  runtimeConfig: {
    public: {
      // API endpoint (backend-v2)
      apiBaseUrl: process.env.API_BASE_URL || 'http://localhost:8056',
      apiUrl: `${process.env.API_BASE_URL || 'http://localhost:8056'}/api`,
      // Gym (tenants.slug) this deployment serves; OTP login is scoped to it.
      // Same variable the branding plugin reads. Empty = unscoped login.
      tenantSlug: process.env.TENANT_SLUG || '',
      // Sentry error monitoring
      sentryDsn: process.env.NUXT_PUBLIC_SENTRY_DSN || '',
      sentryDebug: process.env.NUXT_PUBLIC_SENTRY_DEBUG === 'true',
      environment: process.env.NODE_ENV || 'development',
      appVersion: process.env.APP_VERSION || '1.0.0',
    }
  },

  app: {
    head: {
      title: 'Gym Nexus 會員',
      htmlAttrs: {
        lang: 'zh-TW'
      },
      // Critical inline script to prevent theme flash on hard refresh
      // This runs synchronously before CSS loads to set the correct theme class
      script: [
        {
          innerHTML: `(function(){try{var t=localStorage.getItem('gym-nexus-theme')||'light';var r=t==='system'?(window.matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'):t;document.documentElement.classList.add('theme-'+r);document.documentElement.style.colorScheme=r;}catch(e){}})()`,
          tagPosition: 'head'
        }
      ],
      // Note: Critical CSS is now injected dynamically via server/plugins/branding.ts
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover' },
        { name: 'description', content: 'Gym Nexus 會員 App - 入場、預約、合約管理' },
        { name: 'format-detection', content: 'telephone=no' },
        // PWA Meta Tags
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
        { name: 'apple-mobile-web-app-title', content: 'Gym Nexus' },
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'msapplication-TileColor', content: '#10b981' },
        { name: 'msapplication-tap-highlight', content: 'no' },
        // Theme Color
        { name: 'theme-color', media: '(prefers-color-scheme: light)', content: '#ffffff' },
        { name: 'theme-color', media: '(prefers-color-scheme: dark)', content: '#000000' }
      ],
      link: [
        { rel: 'manifest', href: '/manifest.webmanifest' },
        { rel: 'icon', type: 'image/png', href: '/icons/icon-192x192.png' },
        { rel: 'apple-touch-icon', href: '/icons/apple-touch-icon.png' }
      ]
    },
    pageTransition: { name: 'page', mode: 'out-in' }
  },

  // PWA 配置
  pwa: {
    registerType: 'autoUpdate',
    manifest: {
      name: 'Gym Nexus 會員',
      short_name: 'GymNexus',
      description: '健身房會員入場、預約課程、合約管理',
      lang: 'zh-TW',
      theme_color: '#10b981',
      background_color: '#ffffff',
      display: 'standalone',
      orientation: 'portrait',
      start_url: '/',
      scope: '/',
      icons: [
        {
          src: '/icons/icon-192x192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any'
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
      // Nuxt also globs for optional prerendered _payload.json files.
      globStrict: false,
      globIgnores: ['**/sentry-vendor.*.js'],
      globPatterns: ['**/*.{js,css,html,png,svg,ico,woff2}'],
      runtimeCaching: [
        {
          urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
          handler: 'NetworkOnly',
        },
        {
          // 圖片 - Cache First
          urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp)$/i,
          handler: 'CacheFirst',
          options: {
            cacheName: 'image-cache',
            expiration: {
              maxEntries: 50,
              maxAgeSeconds: 60 * 60 * 24 * 7
            }
          }
        },
        {
          // 字型 - Cache First (long-lived)
          urlPattern: /\.(?:woff2?|ttf|otf|eot)$/i,
          handler: 'CacheFirst',
          options: {
            cacheName: 'font-cache',
            expiration: {
              maxEntries: 20,
              maxAgeSeconds: 60 * 60 * 24 * 365
            }
          }
        }
      ],
      navigateFallback: '/',
      navigateFallbackDenylist: [/^\/api\//]
    },
    client: {
      installPrompt: true,
      periodicSyncForUpdates: 3600
    },
    devOptions: {
      enabled: false,
      type: 'module'
    }
  },

  typescript: {
    strict: true
  },

  // Security headers
  routeRules: {
    '/': { ssr: false, prerender: true },
    '/**': {
      headers: {
        'X-Frame-Options': 'DENY',
        'X-Content-Type-Options': 'nosniff',
        'X-XSS-Protection': '1; mode=block',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
        'Content-Security-Policy': [
          "default-src 'self'",
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.sentry.io",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com data:",
          "img-src 'self' data: blob: https:",
          "connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* wss://localhost:* ws://127.0.0.1:* wss://127.0.0.1:* https://*.sentry.io" + (process.env.API_BASE_URL ? ` ${process.env.API_BASE_URL} ${process.env.API_BASE_URL.replace(/^http/, 'ws')}` : ''),
          "manifest-src 'self'",
          "worker-src 'self' blob:",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'"
        ].join('; ')
      }
    }
  },

  nitro: {
    hooks: {
      // generateSW v2 builds the cache worker without custom imports.
      async compiled(nitro) {
        if (nitro.options.preset === 'nitro-prerender') return
        await appendFile(resolve(nitro.options.output.publicDir, 'sw.js'), '\nimportScripts("/push-events.js");\n')
      },
    },
    // Cloudflare Pages deployment
    preset: 'cloudflare-pages',
    // Additional security headers for Nitro server
    routeRules: {
      '/**': {
        headers: {
          'X-Frame-Options': 'DENY',
          'X-Content-Type-Options': 'nosniff',
          'X-XSS-Protection': '1; mode=block',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
          'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
          'Content-Security-Policy': [
            "default-src 'self'",
            "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.sentry.io",
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
            "font-src 'self' https://fonts.gstatic.com data:",
            "img-src 'self' data: blob: https:",
            "connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* wss://localhost:* ws://127.0.0.1:* wss://127.0.0.1:* https://*.sentry.io" + (process.env.API_BASE_URL ? ` ${process.env.API_BASE_URL} ${process.env.API_BASE_URL.replace(/^http/, 'ws')}` : ''),
            "manifest-src 'self'",
            "worker-src 'self' blob:",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'"
          ].join('; ')
        }
      }
    }
  },

  // Vite configuration with chunk splitting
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
      chunkSizeWarningLimit: 550
    }
  }
})
