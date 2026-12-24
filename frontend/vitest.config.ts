import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

process.env.TZ = 'Asia/Taipei'

const commonExclude = [
  '**/node_modules/**',
  '**/dist/**',
  '**/.nuxt/**',
  '**/cypress/**',
  '**/e2e/**',
  '**/.{idea,git,cache,output,temp}/**',
  // Exclude Playwright tests (root-level .spec.ts files)
  'test-*.spec.ts',
  'playwright*.spec.ts'
]

const sharedAliases = {
  '@test/setup': resolve(__dirname, 'vitest.setup.ts'),
  '@shared': resolve(__dirname, 'packages/shared'),
  '@ui': resolve(__dirname, 'packages/ui'),
  '@gym-nexus/ui/composables': resolve(__dirname, 'packages/ui/composables'),
  '@gym-nexus/ui/components': resolve(__dirname, 'packages/ui/components'),
  '@gym-nexus/ui': resolve(__dirname, 'packages/ui'),
}

function appAliases(appRoot: string) {
  return {
    ...sharedAliases,
    '~/constants': resolve(__dirname, appRoot, 'constants'),
    '~/composables': resolve(__dirname, appRoot, 'composables'),
    '~/utils': resolve(__dirname, appRoot, 'utils'),
    '~/types': resolve(__dirname, appRoot, 'types'),
    '~': resolve(__dirname, appRoot),
    '@': resolve(__dirname, appRoot),
  }
}

// Nuxt sets import.meta.client at build time (`define` does not reach import.meta under Vitest).
// Falsy by default; a test opts into client-only branches with vi.stubGlobal('__TEST_CLIENT__', true).
const importMetaClient = {
  name: 'test-import-meta-client',
  transform: (code: string) => code.includes('import.meta.client')
    ? { code: code.replaceAll('import.meta.client', 'globalThis.__TEST_CLIENT__'), map: null }
    : null,
}

function createProject(name: string, include: string[], alias: Record<string, string>) {
  return {
    plugins: [vue(), importMetaClient],
    test: {
      name,
      globals: true,
      environment: 'happy-dom',
      setupFiles: ['./vitest.setup.ts'],
      include,
      exclude: commonExclude,
    },
    resolve: { alias },
  }
}

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      thresholds: { statements: 40, branches: 29, functions: 34, lines: 41 },
      reporter: ['text', 'json', 'html'],
      include: ['apps/*/app/**/*.{ts,vue}', 'packages/**/*.{ts,vue}'],
      exclude: [
        'node_modules/',
        'test/',
        '**/*.d.ts',
        '**/*.config.*',
        '**/mockData/**',
        '**/.nuxt/**',
      ]
    },
    projects: [
      createProject(
        'admin-web',
        [
          'apps/admin-web/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
          'tests/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
        ],
        appAliases('apps/admin-web/app'),
      ),
      createProject(
        'member-app',
        ['apps/member-app/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
        appAliases('apps/member-app/app'),
      ),
      createProject(
        'coach-app',
        ['apps/coach-app/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
        appAliases('apps/coach-app/app'),
      ),
      createProject(
        'packages',
        ['packages/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
        sharedAliases,
      ),
    ],
  },
})
