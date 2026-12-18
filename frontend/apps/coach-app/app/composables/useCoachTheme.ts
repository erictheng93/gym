const STORAGE_KEY = 'theme'

let unsubscribe: (() => void) | undefined

function stopFollowingSystem() {
  unsubscribe?.()
  unsubscribe = undefined
}

function readStoredDark(): boolean | undefined {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (stored === 'dark' || stored === 'light') return stored === 'dark'
  } catch {
    // fall through to the system preference
  }
}

function writeStoredTheme(dark: boolean) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, dark ? 'dark' : 'light')
  } catch {
    // Ignore storage write errors (e.g. SecurityError in private/sandboxed contexts)
  }
}

export function useCoachTheme() {
  const isDark = useState<boolean>('coach-theme-dark', () => false)
  const initialized = useState<boolean>('coach-theme-initialized', () => false)

  const applyTheme = (dark: boolean) => {
    isDark.value = dark
    if (typeof document === 'undefined') return
    document.documentElement.classList.toggle('dark', dark)
  }

  const initTheme = () => {
    if (initialized.value) return
    initialized.value = true
    const stored = readStoredDark()
    if (stored !== undefined) return applyTheme(stored)

    const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
    applyTheme(media?.matches ?? false)
    const onChange = (event: MediaQueryListEvent) => applyTheme(event.matches)
    media?.addEventListener?.('change', onChange)
    unsubscribe = () => media?.removeEventListener?.('change', onChange)
  }

  const disposeTheme = () => {
    stopFollowingSystem()
    initialized.value = false
  }

  const toggleDark = () => {
    stopFollowingSystem()
    applyTheme(!isDark.value)
    writeStoredTheme(isDark.value)
  }

  return {
    isDark: readonly(isDark),
    initTheme,
    disposeTheme,
    toggleDark,
  }
}
