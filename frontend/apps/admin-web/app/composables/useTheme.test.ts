import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { useTheme } from './useTheme'

describe('useTheme', () => {
  let systemPrefersDark = false
  let mediaListener: (() => void) | undefined
  const removeEventListener = vi.fn()
  let setAttributeSpy: ReturnType<typeof vi.spyOn>
  let wrappers: VueWrapper[] = []

  const mountTheme = () => {
    let api!: ReturnType<typeof useTheme>
    const Comp = defineComponent({
      setup() {
        api = useTheme()
        return {}
      },
      template: '<div />'
    })
    const wrapper = mount(Comp)
    wrappers.push(wrapper)
    return { ...api, wrapper }
  }

  beforeEach(() => {
    systemPrefersDark = false
    mediaListener = undefined
    removeEventListener.mockClear()
    wrappers = []

    vi.spyOn(window, 'matchMedia').mockImplementation(() => ({
      get matches() {
        return systemPrefersDark
      },
      media: '(prefers-color-scheme: dark)',
      addEventListener: vi.fn((_event: string, cb: () => void) => {
        mediaListener = cb
      }),
      removeEventListener
    }) as unknown as MediaQueryList)
    setAttributeSpy = vi.spyOn(document.documentElement, 'setAttribute')

    const store: Record<string, string> = {}
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => { store[k] = v },
      removeItem: (k: string) => { delete store[k] }
    })

    // Seed default theme state to 'dark' for consistent test baseline
    const init = mountTheme()
    init.setTheme('dark')
    init.wrapper.unmount()
    wrappers = []
    setAttributeSpy.mockClear()
    removeEventListener.mockClear()
    mediaListener = undefined
  })

  afterEach(() => {
    for (const w of wrappers) w.unmount()
    wrappers = []
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('isDark / theme', () => {
    it('should reactively follow the system preference when theme is system on the same mounted component', async () => {
      systemPrefersDark = false
      const { isDark, theme, setTheme } = mountTheme()
      setTheme('system')
      await nextTick()

      expect(isDark.value).toBe(false)
      expect(theme.value).toBe('light')
      expect(setAttributeSpy).toHaveBeenLastCalledWith('data-theme', 'light')

      // OS switches from light to dark while the same component stays mounted
      systemPrefersDark = true
      mediaListener!()
      await nextTick()

      expect(isDark.value).toBe(true)
      expect(theme.value).toBe('dark')
      expect(setAttributeSpy).toHaveBeenLastCalledWith('data-theme', 'dark')

      // OS switches back from dark to light
      systemPrefersDark = false
      mediaListener!()
      await nextTick()

      expect(isDark.value).toBe(false)
      expect(theme.value).toBe('light')
      expect(setAttributeSpy).toHaveBeenLastCalledWith('data-theme', 'light')
    })

    it('should ignore the system preference when theme is explicit', () => {
      const { isDark, theme, setTheme } = mountTheme()

      systemPrefersDark = true
      setTheme('light')
      expect(isDark.value).toBe(false)
      expect(theme.value).toBe('light')

      systemPrefersDark = false
      setTheme('dark')
      expect(isDark.value).toBe(true)
      expect(theme.value).toBe('dark')
    })
  })

  describe('setTheme', () => {
    it.each(['light', 'dark', 'system'] as const)('should set theme to %s', (value) => {
      const { userTheme, setTheme } = mountTheme()
      setTheme(value)
      expect(userTheme.value).toBe(value)
    })

    it('should share the theme between instances', () => {
      const first = mountTheme()
      const second = mountTheme()
      first.setTheme('light')
      expect(second.userTheme.value).toBe('light')
    })
  })

  describe('toggleTheme', () => {
    it('should toggle from light to dark', () => {
      const { userTheme, setTheme, toggleTheme } = mountTheme()
      setTheme('light')
      toggleTheme()
      expect(userTheme.value).toBe('dark')
    })

    it('should toggle from dark to light', () => {
      const { userTheme, toggleTheme } = mountTheme()
      toggleTheme()
      expect(userTheme.value).toBe('light')
    })

    it('should switch from system to light when system prefers dark', () => {
      systemPrefersDark = true
      const { userTheme, setTheme, toggleTheme } = mountTheme()
      setTheme('system')
      toggleTheme()
      expect(userTheme.value).toBe('light')
    })

    it('should switch from system to dark when system prefers light', () => {
      systemPrefersDark = false
      const { userTheme, setTheme, toggleTheme } = mountTheme()
      setTheme('system')
      toggleTheme()
      expect(userTheme.value).toBe('dark')
    })
  })

  describe('persistence', () => {
    it('restores the saved theme on mount and saves changes', async () => {
      const store: Record<string, string> = { 'gym-nexus-theme': 'dark' }
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => { store[k] = v }
      })
      useState('gym-nexus-theme').value = 'light'
      useState('theme-restored').value = false // a fresh page load
      setAttributeSpy.mockClear()

      const { userTheme, setTheme } = mountTheme()

      expect(userTheme.value).toBe('dark')
      expect(setAttributeSpy).toHaveBeenCalledWith('data-theme', 'dark')

      // Changing theme triggers real Vue watch and persists the new value to localStorage
      setTheme('light')
      await nextTick()
      expect(store['gym-nexus-theme']).toBe('light')
    })
  })

  describe('applying theme to the document', () => {
    it('should set data-theme on mount from the current theme', () => {
      useState('gym-nexus-theme').value = 'light'
      setAttributeSpy.mockClear()

      mountTheme()

      expect(setAttributeSpy).toHaveBeenCalledWith('data-theme', 'light')
    })

    it('should resolve system theme to the system preference on mount', () => {
      systemPrefersDark = true
      useState('gym-nexus-theme').value = 'system'
      setAttributeSpy.mockClear()

      mountTheme()

      expect(setAttributeSpy).toHaveBeenCalledWith('data-theme', 'dark')
    })

    it('should re-apply data-theme when the user theme changes', async () => {
      const { setTheme } = mountTheme()
      setAttributeSpy.mockClear()

      setTheme('light')
      await nextTick()

      expect(setAttributeSpy).toHaveBeenCalledWith('data-theme', 'light')
    })

    it('should re-apply data-theme when the system preference changes', async () => {
      const { setTheme } = mountTheme()
      setTheme('system')
      await nextTick()
      setAttributeSpy.mockClear()
      expect(mediaListener).toBeDefined()

      systemPrefersDark = true
      mediaListener!()

      expect(setAttributeSpy).toHaveBeenCalledWith('data-theme', 'dark')
    })

    it('should remove the media query listener on unmount', () => {
      const { wrapper } = mountTheme()
      expect(mediaListener).toBeDefined()

      wrapper.unmount()

      expect(removeEventListener).toHaveBeenCalledWith('change', mediaListener)
    })
  })

  describe('browser compatibility fallbacks', () => {
    it('mounts and applies theme cleanly when window.matchMedia is unavailable', () => {
      const originalMatchMedia = window.matchMedia
      Object.defineProperty(window, 'matchMedia', { value: undefined, configurable: true, writable: true })
      try {
        useState('gym-nexus-theme').value = 'system'
        setAttributeSpy.mockClear()

        const { isDark, theme, wrapper } = mountTheme()

        expect(isDark.value).toBe(false)
        expect(theme.value).toBe('light')
        expect(setAttributeSpy).toHaveBeenCalledWith('data-theme', 'light')
        expect(() => wrapper.unmount()).not.toThrow()
      } finally {
        Object.defineProperty(window, 'matchMedia', { value: originalMatchMedia, configurable: true, writable: true })
      }
    })

    it('still applies theme when localStorage throws SecurityError', async () => {
      const securityErr = new DOMException('Access denied', 'SecurityError')
      vi.stubGlobal('localStorage', {
        getItem: () => { throw securityErr },
        setItem: () => { throw securityErr },
        removeItem: () => { throw securityErr },
      })
      useState('gym-nexus-theme').value = 'light'
      useState('theme-restored').value = false
      setAttributeSpy.mockClear()

      const { setTheme } = mountTheme()
      expect(setAttributeSpy).toHaveBeenCalledWith('data-theme', 'light')

      setTheme('dark')
      await nextTick()
      expect(setAttributeSpy).toHaveBeenLastCalledWith('data-theme', 'dark')
    })

    it('supports legacy MediaQueryList with addListener/removeListener only', async () => {
      let legacyCb: (() => void) | undefined
      const removeListener = vi.fn()
      vi.spyOn(window, 'matchMedia').mockImplementation(() => ({
        get matches() { return systemPrefersDark },
        media: '(prefers-color-scheme: dark)',
        addListener: vi.fn((cb: () => void) => { legacyCb = cb }),
        removeListener,
      }) as unknown as MediaQueryList)

      systemPrefersDark = false
      const { isDark, theme, setTheme, wrapper } = mountTheme()
      setTheme('system')
      await nextTick()
      expect(legacyCb).toBeDefined()
      expect(isDark.value).toBe(false)

      systemPrefersDark = true
      legacyCb!()
      await nextTick()
      expect(isDark.value).toBe(true)
      expect(theme.value).toBe('dark')

      wrapper.unmount()
      expect(removeListener).toHaveBeenCalledWith(legacyCb)
    })
  })
})
