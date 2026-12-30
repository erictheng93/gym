import { useFetch, type FetchOptions } from '~/composables/core/useFetch'

export interface LegacySummary {
  id: string
  title: string
  signedAt: string
  linked: boolean
}

interface LinkState {
  version: string
  linked: boolean
  contract: { id: string; contractNo: string } | null
  linkReason: string | null
}

export interface LegacyDocument extends LegacySummary, LinkState {
  content: string
  signature: { x: number; y: number }[][] | null
  coachName: string | null
  createdAt: string
  updatedAt: string
}

export function useLegacyContracts(memberId: string) {
  const { apiFetch } = useFetch()
  const base = `/members/${memberId}/legacy-contracts`
  async function request<T>(path: string, options?: FetchOptions) {
    const response = await apiFetch<T>(base + path, options)
    if (!response.data) throw new Error(response.error || '無法取得歷史合約')
    return response.data
  }
  return {
    list: () => request<LegacySummary[]>(''),
    read: (id: string) => request<LegacyDocument>('/' + id),
    link: (id: string, contractId: string | null, reason: string, expectedVersion: string) =>
      request<LinkState>('/' + id + '/link', { method: 'PUT', body: { contractId, reason, expectedVersion } })
  }
}
