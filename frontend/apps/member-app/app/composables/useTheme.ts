/**
 * 主題管理 Composable
 * 支援 Light / Dark / System 三種模式
 */

export type ThemeMode = 'light' | 'dark' | 'system'

const STORAGE_KEY = 'gym-nexus-theme'
const DEFAULT_THEME: ThemeMode = 'system'

function isValidThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system'
}

function readStoredTheme(): ThemeMode | null {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY)
    return isValidThemeMode(stored) ? stored : null
  } catch {
    return null
  }
}

function writeStoredTheme(mode: ThemeMode) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, mode)
  } catch {
    // Ignore storage write errors (e.g. SecurityError in private/sandboxed contexts)
  }
}

function getPrefersDarkMediaQuery(): MediaQueryList | undefined {
  if (typeof window === 'undefined') return undefined
  return window.matchMedia?.('(prefers-color-scheme: dark)')
}

// Global state (shared across components)
const themeMode = ref<ThemeMode>(DEFAULT_THEME)
const resolvedTheme = ref<'light' | 'dark'>('light')
let isMediaListenerInitialized = false

export function useTheme() {
  const isClient = typeof window !== 'undefined' && typeof document !== 'undefined'

  // Get system preference
  const getSystemTheme = (): 'light' | 'dark' => {
    if (!isClient) return 'light'
    return getPrefersDarkMediaQuery()?.matches ? 'dark' : 'light'
  }

  // Resolve the actual theme based on mode
  const resolveTheme = (mode: ThemeMode): 'light' | 'dark' => {
    if (mode === 'system') {
      return getSystemTheme()
    }
    return mode
  }

  // Apply theme to document
  const applyTheme = (theme: 'light' | 'dark') => {
    if (!isClient) return

    const root = document.documentElement

    // Remove existing theme classes
    root.classList.remove('theme-light', 'theme-dark')

    // Add new theme class
    root.classList.add(`theme-${theme}`)

    // Also set color-scheme for native elements
    root.style.colorScheme = theme

    // Update meta theme-color for mobile browsers
    const metaThemeColor = document.querySelector('meta[name="theme-color"]')
    if (metaThemeColor) {
      metaThemeColor.setAttribute('content', theme === 'dark' ? '#000000' : '#ffffff')
    }
  }

  // Set theme mode
  const setTheme = (mode: ThemeMode) => {
    const safeMode: ThemeMode = isValidThemeMode(mode) ? mode : DEFAULT_THEME
    themeMode.value = safeMode
    resolvedTheme.value = resolveTheme(safeMode)

    if (isClient) {
      writeStoredTheme(safeMode)
      applyTheme(resolvedTheme.value)
    }
  }

  // Initialize theme from storage or default
  const initTheme = () => {
    if (!isClient) return

    const stored = readStoredTheme()
    const mode: ThemeMode = stored ?? DEFAULT_THEME

    themeMode.value = mode
    resolvedTheme.value = resolveTheme(mode)
    applyTheme(resolvedTheme.value)

    // Listen for system theme changes (attach at most once across the lifecycle)
    if (!isMediaListenerInitialized) {
      const mediaQuery = getPrefersDarkMediaQuery()
      if (mediaQuery) {
        const onMediaChange = () => {
          if (themeMode.value === 'system') {
            resolvedTheme.value = getSystemTheme()
            applyTheme(resolvedTheme.value)
          }
        }
        if (typeof mediaQuery.addEventListener === 'function') {
          mediaQuery.addEventListener('change', onMediaChange)
        } else if (typeof mediaQuery.addListener === 'function') {
          mediaQuery.addListener(onMediaChange)
        }
        isMediaListenerInitialized = true
      }
    }
  }

  // Computed properties
  const isDark = computed(() => resolvedTheme.value === 'dark')
  const isLight = computed(() => resolvedTheme.value === 'light')
  const isSystem = computed(() => themeMode.value === 'system')

  return {
    themeMode: readonly(themeMode),
    resolvedTheme: readonly(resolvedTheme),
    isDark,
    isLight,
    isSystem,
    setTheme,
    initTheme,
  }
}
