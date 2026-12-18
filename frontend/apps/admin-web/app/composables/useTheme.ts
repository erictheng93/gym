import { STORAGE_KEYS } from '~/constants'

export const useTheme = () => {
  const userTheme = useState<'light' | 'dark' | 'system'>(STORAGE_KEYS.THEME, () => 'system')
  // Restore the saved choice once per app, not on every component that calls useTheme()
  const restored = useState('theme-restored', () => false)
  const systemPrefersDark = useState<boolean>('theme-system-dark', () => {
    if (import.meta.server || typeof window === 'undefined') return false
    return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? false
  })

  const isDark = computed(() => {
    if (import.meta.server) {
      return false // SSR cannot see the system preference; the inline head script applies the real theme before paint
    }
    if (userTheme.value === 'system') {
      return systemPrefersDark.value
    }
    return userTheme.value === 'dark'
  })

  const theme = computed(() => isDark.value ? 'dark' : 'light')

  const setTheme = (newTheme: 'light' | 'dark' | 'system') => {
    userTheme.value = newTheme
  }

  const toggleTheme = () => {
    if (userTheme.value === 'system') {
      userTheme.value = systemPrefersDark.value ? 'light' : 'dark'
    } else {
      userTheme.value = userTheme.value === 'dark' ? 'light' : 'dark'
    }
  }

  let mediaQuery: MediaQueryList | undefined
  let onMediaChange: (() => void) | undefined
  let stopThemeWatch: (() => void) | undefined

  const applyTheme = () => {
    if (import.meta.server || typeof document === 'undefined') return
    try {
      globalThis.localStorage?.setItem(STORAGE_KEYS.THEME, userTheme.value)
    } catch {
      // Still apply theme to document even when storage write is blocked
    }
    const dark = userTheme.value === 'system'
      ? systemPrefersDark.value
      : userTheme.value === 'dark'
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light')
  }

  // Apply theme to document (client-side only)
  onMounted(() => {
    mediaQuery = window.matchMedia?.('(prefers-color-scheme: dark)')
    systemPrefersDark.value = mediaQuery?.matches ?? false

    if (!restored.value) {
      restored.value = true
      try {
        const stored = globalThis.localStorage?.getItem(STORAGE_KEYS.THEME)
        if (stored === 'light' || stored === 'dark' || stored === 'system') userTheme.value = stored
      } catch {
        // Ignore storage access errors (e.g. SecurityError in private/sandboxed contexts)
      }
    }

    onMediaChange = () => {
      systemPrefersDark.value = mediaQuery?.matches ?? false
      applyTheme()
    }

    applyTheme()
    stopThemeWatch = watch(userTheme, applyTheme)

    // Listen for system theme changes (support legacy MediaQueryList.addListener fallback)
    if (typeof mediaQuery?.addEventListener === 'function') {
      mediaQuery.addEventListener('change', onMediaChange)
    } else if (typeof mediaQuery?.addListener === 'function') {
      mediaQuery.addListener(onMediaChange)
    }
  })

  onUnmounted(() => {
    stopThemeWatch?.()
    if (!mediaQuery || !onMediaChange) return
    if (typeof mediaQuery.removeEventListener === 'function') {
      mediaQuery.removeEventListener('change', onMediaChange)
    } else if (typeof mediaQuery.removeListener === 'function') {
      mediaQuery.removeListener(onMediaChange)
    }
  })

  return {
    theme,
    isDark,
    userTheme,
    setTheme,
    toggleTheme
  }
}
