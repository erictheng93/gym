import { useFetch } from '~/composables/core/useFetch'
import type { PlanType } from './usePlans'

export interface ContractTemplate {
  planType: PlanType
  version: number
  isActive: boolean
  name: string
  body: string
}

const path = '/contract-templates'

export function useContractTemplates() {
  const { apiFetch } = useFetch()
  const { apiBaseUrl } = useRuntimeConfig().public

  async function list() {
    const { data } = await apiFetch<{ templates: ContractTemplate[]; fields: string[] }>(path)
    if (!data) throw new Error('無法載入合約範本')
    return data
  }

  async function publish(planType: PlanType, name: string, body: string, baseVersion: number | null) {
    const { data } = await apiFetch<ContractTemplate>(path, {
      method: 'POST', body: { planType, name, body, baseVersion }
    })
    if (!data) throw new Error('無法發布合約範本')
    return data
  }

  async function preview(planType: PlanType, body: string) {
    const { data } = await apiFetch<{ text: string }>(path + '/preview', {
      method: 'POST', body: { planType, body, format: 'text' }
    })
    if (!data) throw new Error('無法產生預覽')
    return data.text
  }

  async function download(planType: PlanType, body: string) {
    const response = await fetch(apiBaseUrl + '/api' + path + '/preview', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planType, body, format: 'pdf' })
    })
    if (!response.ok) {
      const error = await response.json().catch(() => null)
      throw new Error(error?.error || '無法下載預覽 PDF')
    }
    const url = URL.createObjectURL(await response.blob())
    const link = document.createElement('a')
    link.href = url
    link.download = '合約範本預覽.pdf'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }

  return { list, publish, preview, download }
}
