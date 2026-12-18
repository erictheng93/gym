/**
 * useToast - Toast Notifications Composable
 */

interface Toast {
  id: number
  type: 'success' | 'error' | 'warning' | 'info'
  message: string
}

let toastId = 0
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>()

export const useToast = () => {
  const toasts = useState<Toast[]>('toasts', () => [])

  const removeToast = (id: number) => {
    const timer = toastTimers.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      toastTimers.delete(id)
    }
    toasts.value = toasts.value.filter(t => t.id !== id)
  }

  const addToast = (type: Toast['type'], message: string, duration = 3000) => {
    const id = ++toastId
    toasts.value.push({ id, type, message })

    if (duration > 0) {
      const timer = setTimeout(() => {
        toastTimers.delete(id)
        removeToast(id)
      }, duration)
      toastTimers.set(id, timer)
    }
  }

  const success = (message: string, duration?: number) => addToast('success', message, duration)
  const error = (message: string, duration?: number) => addToast('error', message, duration)
  const warning = (message: string, duration?: number) => addToast('warning', message, duration)
  const info = (message: string, duration?: number) => addToast('info', message, duration)

  return {
    toasts,
    success,
    error,
    warning,
    info,
    removeToast,
  }
}
