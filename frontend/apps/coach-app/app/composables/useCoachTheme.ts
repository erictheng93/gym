const STORAGE_KEY = 'theme'

function readStoredDark(): boolean {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (stored === 'dark' || stored === 'light') return stored === 'dark'
  } catch {
    // fall through to the system preference
  }
  return globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? false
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
    if (typeof document === 'undefined') return
    document.documentElement.classList.toggle('dark', dark)
  }

  const initTheme = () => {
    if (!initialized.value) {
      initialized.value = true
      isDark.value = readStoredDark()
    }
    applyTheme(isDark.value)
  }

  const toggleDark = () => {
    isDark.value = !isDark.value
    applyTheme(isDark.value)
    writeStoredTheme(isDark.value)
  }

  return {
    isDark: readonly(isDark),
    initTheme,
    toggleDark,
  }
}
