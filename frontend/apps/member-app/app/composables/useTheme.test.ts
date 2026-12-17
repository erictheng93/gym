import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

describe('member-app useTheme', () => {
  let systemPrefersDark = false
  let mediaListener: (() => void) | undefined
  let originalMatchMedia: typeof window.matchMedia

  beforeEach(() => {
    vi.resetModules()
    systemPrefersDark = false
    mediaListener = undefined
    originalMatchMedia = window.matchMedia
    document.documentElement.className = ''
    document.documentElement.style.colorScheme = ''

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({
        get matches() { return systemPrefersDark },
        media: '(prefers-color-scheme: dark)',
        addEventListener: vi.fn((_event: string, cb: () => void) => {
          mediaListener = cb
        }),
        removeEventListener: vi.fn(),
      })),
    })

    const store: Record<string, string> = {}
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => { store[k] = v },
      removeItem: (k: string) => { delete store[k] },
    })
  })

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('initializes from valid stored theme and updates document classes', async () => {
    localStorage.setItem('gym-nexus-theme', 'dark')
    const { useTheme } = await import('./useTheme')
    const { themeMode, resolvedTheme, isDark, initTheme } = useTheme()

    initTheme()

    expect(themeMode.value).toBe('dark')
    expect(resolvedTheme.value).toBe('dark')
    expect(isDark.value).toBe(true)
    expect(document.documentElement.classList.contains('theme-dark')).toBe(true)
    expect(document.documentElement.style.colorScheme).toBe('dark')
  })

  it('falls back to the system preference when stored theme value is invalid (never applies theme-bad)', async () => {
    localStorage.setItem('gym-nexus-theme', 'bad')
    const { useTheme } = await import('./useTheme')
    const { themeMode, resolvedTheme, initTheme } = useTheme()

    initTheme()

    expect(themeMode.value).toBe('system')
    expect(resolvedTheme.value).toBe('light')
    expect(document.documentElement.classList.contains('theme-light')).toBe(true)
    expect(document.documentElement.classList.contains('theme-bad')).toBe(false)
  })

  it('follows a dark system preference when nothing is stored', async () => {
    systemPrefersDark = true
    const { useTheme } = await import('./useTheme')
    const { themeMode, resolvedTheme, initTheme } = useTheme()

    initTheme()

    expect(themeMode.value).toBe('system')
    expect(resolvedTheme.value).toBe('dark')
    expect(document.documentElement.classList.contains('theme-dark')).toBe(true)
  })

  it('does not throw when localStorage throws SecurityError on read or write', async () => {
    const err = new DOMException('Blocked', 'SecurityError')
    vi.stubGlobal('localStorage', {
      getItem: () => { throw err },
      setItem: () => { throw err },
      removeItem: () => { throw err },
    })
    const { useTheme } = await import('./useTheme')
    const { resolvedTheme, initTheme, setTheme } = useTheme()

    expect(() => initTheme()).not.toThrow()
    expect(resolvedTheme.value).toBe('light')
    expect(document.documentElement.classList.contains('theme-light')).toBe(true)

    expect(() => setTheme('dark')).not.toThrow()
    expect(resolvedTheme.value).toBe('dark')
    expect(document.documentElement.classList.contains('theme-dark')).toBe(true)
  })

  it('does not throw when window.matchMedia is unavailable', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: undefined,
    })
    localStorage.setItem('gym-nexus-theme', 'system')
    const { useTheme } = await import('./useTheme')
    const { resolvedTheme, initTheme } = useTheme()

    expect(() => initTheme()).not.toThrow()
    expect(resolvedTheme.value).toBe('light')
    expect(document.documentElement.classList.contains('theme-light')).toBe(true)
  })

  it('reactively updates resolvedTheme on system preference change via addEventListener', async () => {
    localStorage.setItem('gym-nexus-theme', 'system')
    const { useTheme } = await import('./useTheme')
    const { resolvedTheme, isDark, initTheme } = useTheme()

    initTheme()
    expect(resolvedTheme.value).toBe('light')
    expect(mediaListener).toBeDefined()

    systemPrefersDark = true
    mediaListener!()
    expect(resolvedTheme.value).toBe('dark')
    expect(isDark.value).toBe(true)
    expect(document.documentElement.classList.contains('theme-dark')).toBe(true)
  })

  it('supports legacy MediaQueryList with addListener only', async () => {
    let legacyCb: (() => void) | undefined
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({
        get matches() { return systemPrefersDark },
        media: '(prefers-color-scheme: dark)',
        addListener: vi.fn((cb: () => void) => { legacyCb = cb }),
        removeListener: vi.fn(),
      })),
    })
    localStorage.setItem('gym-nexus-theme', 'system')
    const { useTheme } = await import('./useTheme')
    const { resolvedTheme, isDark, initTheme } = useTheme()

    initTheme()
    expect(resolvedTheme.value).toBe('light')
    expect(legacyCb).toBeDefined()

    systemPrefersDark = true
    legacyCb!()
    expect(resolvedTheme.value).toBe('dark')
    expect(isDark.value).toBe(true)
    expect(document.documentElement.classList.contains('theme-dark')).toBe(true)
  })
})
