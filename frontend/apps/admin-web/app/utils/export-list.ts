import { toLocalDateString } from '@gym-nexus/shared/utils'

export async function exportList(baseUrl: string, list: string, filters: Record<string, string>) {
  const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value))
  const response = await fetch(`${baseUrl}/api/${list}/export?${params}`, { credentials: 'include' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = `${list}_${toLocalDateString()}.csv`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
