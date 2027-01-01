import { getErrorStatus } from '@shared/composables/useOfflineSyncCore'
/**
 * useAuthV2 - Authentication composable for backend-v2
 */
import { MESSAGES } from '~/constants'
import { useErrorHandler } from '~/composables/core/useErrorHandler'
import { saveSession, loadSession, clearSession } from '~/utils/session-storage'

export interface User {
  id: string
  email: string
  role: string
  permissions?: Record<string, Record<string, boolean>>
  employeeId: string | null
  tenantId: string | null
  first_name?: string | null
  last_name?: string | null
}

// Alias for backwards compatibility
export type Employee = CurrentEmployee

export interface CurrentEmployee {
  id: string
  full_name: string
  employee_code: string | null
  branch_id: string | null
  branch_name: string | null
  job_title_id: string | null
  job_title_name: string | null
}

interface ApiResponse<T> {
  success: boolean
  data?: T
  error?: string
}

let inFlightCheckAuthPromise: Promise<boolean> | null = null
let inFlightExpirePromise: Promise<void> | null = null

export const useAuthV2 = () => {
  const config = useRuntimeConfig()
  const { handleError } = useErrorHandler()
  const toast = useToast()

  const apiBaseUrl = config.public?.apiBaseUrl || 'http://localhost:8056'

  const user = useState<User | null>('auth_user', () => null)
  const currentEmployee = useState<CurrentEmployee | null>('auth_employee', () => null)
  const isAuthenticated = computed(() => !!user.value)
  const isLoading = useState('auth_loading', () => false)
  const isLoggingOut = useState('auth_logging_out', () => false)

  // Helper for API requests
  const apiRequest = async <T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<ApiResponse<T>> => {
    const { headers: optionHeaders, ...restOptions } = options
    const headers: HeadersInit = {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(optionHeaders || {}),
    }
    const response = await fetch(`${apiBaseUrl}${endpoint}`, {
      ...restOptions,
      credentials: 'include',
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    })

    if (!response.ok) {
      const data = await response.json().catch(() => ({}))
      throw Object.assign(new Error(data.error || `HTTP ${response.status}`), { status: response.status, code: data.code })
    }
    return response.json()
  }

  const login = async (email: string, password: string, tenantSlug?: string) => {
    isLoading.value = true
    try {
      interface LoginData {
        user: User
        employee: {
          id: string
          fullName: string
          employeeCode: string | null
          branchId: string | null
          branchName: string | null
          jobTitleId: string | null
          jobTitleName: string | null
        } | null
      }

      const response = await apiRequest<LoginData>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, tenantSlug: config.public?.tenantSlug || tenantSlug || undefined }),
      })

      if (!response.success || !response.data) {
        throw new Error(response.error || 'Login failed')
      }

      user.value = response.data.user

      // Set employee info from login response
      if (response.data.employee) {
        currentEmployee.value = {
          id: response.data.employee.id,
          full_name: response.data.employee.fullName,
          employee_code: response.data.employee.employeeCode,
          branch_id: response.data.employee.branchId,
          branch_name: response.data.employee.branchName,
          job_title_id: response.data.employee.jobTitleId,
          job_title_name: response.data.employee.jobTitleName,
        }
      } else {
        currentEmployee.value = null
      }

      // Save session to localStorage for persistence
      if (user.value) {
        saveSession(user.value, currentEmployee.value)
      }

      toast.success('登入成功')
      return { success: true as const }
    } catch (error: unknown) {
      handleError(error, {
        context: 'useAuthV2.login',
        customMessage: MESSAGES.AUTH.LOGIN_ERROR,
        redirectOnAuth: false
      })
      const errorMessage = error instanceof Error ? error.message : MESSAGES.AUTH.LOGIN_ERROR
      return { success: false as const, code: (error as { code?: string })?.code, error: errorMessage }
    } finally {
      isLoading.value = false
    }
  }

  const expireSession = async () => {
    if (inFlightExpirePromise) return inFlightExpirePromise
    inFlightExpirePromise = Promise.resolve().then(() => {
      clearSession()
      clearNuxtState()
      user.value = null
      currentEmployee.value = null
      reloadNuxtApp({ path: '/login', force: true })
    }).finally(() => {
      inFlightExpirePromise = null
    })
    return inFlightExpirePromise
  }

  const logout = async () => {
    if (isLoggingOut.value) return
    isLoggingOut.value = true
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' })
    } catch (error) {
      // The cookie is still valid: showing the login page would let the next person at this computer straight back in
      if ((error as { status?: number }).status !== 401) {
        isLoggingOut.value = false
        toast.error('登出失敗，您仍在登入狀態，請確認網路後再試')
        return
      }
    }
    await expireSession()
  }

  interface MeData {
    user: User & { isActive: boolean }
    employee: {
      id: string
      fullName: string
      employeeCode: string | null
      phone: string | null
      branchId: string | null
      branchName: string | null
      jobTitleId: string | null
      jobTitleName: string | null
    } | null
  }

  const fetchUser = async (): Promise<'ok' | 'denied' | 'disabled' | 'unavailable'> => {
    try {
      const response = await apiRequest<MeData>('/api/auth/me')
      if (response.success && response.data?.user) {
        user.value = {
          id: response.data.user.id,
          email: response.data.user.email,
          role: response.data.user.role,
          permissions: response.data.user.permissions,
          employeeId: response.data.user.employeeId,
          tenantId: response.data.user.tenantId,
        }

        // Also update employee info from /me response
        if (response.data.employee) {
          currentEmployee.value = {
            id: response.data.employee.id,
            full_name: response.data.employee.fullName,
            employee_code: response.data.employee.employeeCode,
            branch_id: response.data.employee.branchId,
            branch_name: response.data.employee.branchName,
            job_title_id: response.data.employee.jobTitleId,
            job_title_name: response.data.employee.jobTitleName,
          }
        } else {
          currentEmployee.value = null
        }
        return 'ok'
      } else if (response.success && !response.data?.user) {
        user.value = null
        currentEmployee.value = null
        return 'denied'
      }
      return 'unavailable'
    } catch (error) {
      handleError(error, {
        context: 'useAuthV2.fetchUser',
        showToast: false,
        redirectOnAuth: false
      })
      const disabled = getErrorStatus(error) === 403 && (error as { code?: string }).code === 'ACCOUNT_DISABLED'
      if (!disabled && getErrorStatus(error) !== 401) return 'unavailable'
      user.value = null
      currentEmployee.value = null
      return disabled ? 'disabled' : 'denied'
    }
  }

  const fetchCurrentEmployee = async () => {
    // Employee info is now fetched together with user in /me endpoint
    // This method is kept for backwards compatibility
    if (!user.value) {
      currentEmployee.value = null
    }
  }

  const checkAuth = async () => {
    if (inFlightCheckAuthPromise) return inFlightCheckAuthPromise
    inFlightCheckAuthPromise = (async () => {
      try {
        let status = await fetchUser()
        const cached = loadSession()
        if (status === 'denied' && cached) {
          try {
            await apiRequest('/api/auth/refresh', { method: 'POST' })
            status = await fetchUser()
          } catch (error) {
            if (getErrorStatus(error) !== 401) status = 'unavailable'
          }
        }
        if (status === 'ok' && user.value) {
          saveSession(user.value, currentEmployee.value)
          return true
        }
        if (status === 'unavailable' && user.value?.role !== 'coach' && cached?.user.role !== 'coach') {
          if (!user.value && cached) {
            user.value = cached.user
            currentEmployee.value = cached.employee
          }
          return !!user.value
        }
        clearSession()
        return false
      } finally {
        inFlightCheckAuthPromise = null
      }
    })()
    return inFlightCheckAuthPromise
  }

  const changePassword = async (currentPassword: string, newPassword: string) => {
    try {
      const response = await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      })

      if (!response.success) {
        throw new Error(response.error || 'Failed to change password')
      }

      toast.success('密碼已更新')
      return { success: true }
    } catch (error) {
      handleError(error, {
        context: 'useAuthV2.changePassword',
        customMessage: '密碼更新失敗'
      })
      return { success: false }
    }
  }

  return {
    user,
    currentEmployee,
    isAuthenticated,
    isLoading,
    login,
    logout,
    isLoggingOut,
    expireSession,
    fetchUser,
    fetchCurrentEmployee,
    checkAuth,
    changePassword
  }
}
