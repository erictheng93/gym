import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useCoachTheme } from './useCoachTheme'

describe('useCoachTheme', () => {
  beforeEach(() => {
    document.documentElement.classList.remove('dark')
    const store: Record<string, string> = {}
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => { store[k] = v },
      removeItem: (k: string) => { delete store[k] },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('follows a dark system preference when nothing is stored', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const { isDark, initTheme } = useCoachTheme()

    initTheme()

    expect(isDark.value).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('initializes from stored theme and toggles cleanly across callers', () => {
    localStorage.setItem('theme', 'dark')
    const a = useCoachTheme()
    const b = useCoachTheme()

    a.initTheme()
    expect(a.isDark.value).toBe(true)
    expect(b.isDark.value).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    b.toggleDark()
    expect(a.isDark.value).toBe(false)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(localStorage.getItem('theme')).toBe('light')
  })

  it('does not throw and still applies theme when localStorage throws SecurityError', () => {
    const err = new DOMException('Blocked', 'SecurityError')
    vi.stubGlobal('localStorage', {
      getItem: () => { throw err },
      setItem: () => { throw err },
      removeItem: () => { throw err },
    })

    const { isDark, initTheme, toggleDark } = useCoachTheme()
    expect(() => initTheme()).not.toThrow()
    expect(isDark.value).toBe(false)
    expect(document.documentElement.classList.contains('dark')).toBe(false)

    expect(() => toggleDark()).not.toThrow()
    expect(isDark.value).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })
})
