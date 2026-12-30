import { useFetch } from '~/composables/core/useFetch'
import { compactQuery } from '~/utils/query'

/** One instalment as the server derives it from the contract's paid total; amounts are decimal strings */
export interface ReceivableState {
  /** null, with no due date, for a balance no instalment covers */
  id: string | null
  dueDate: string | null
  amount: string
  paid: string
  writtenOff: string
  outstanding: string
  overdue: boolean
}

export interface ReceivableRow extends ReceivableState {
  contractId: string
  contractNo: string
  contractStatus: string
  memberId: string
  memberName: string
  branchId: string
  branchName: string
}

export type ReceivableView = 'open' | 'overdue' | 'ended'

export const isScheduled = (states: ReceivableState[]) => states.some(row => row.id)
/** The one instalment the server takes money for: the earliest that is not settled */
export const currentInstalment = (states: ReceivableState[]) => states.find(row => Number(row.outstanding) > 0)
export const totalOutstanding = (states: ReceivableState[]) =>
  states.reduce((cents, row) => cents + Math.round(Number(row.outstanding) * 100), 0) / 100

export function useReceivables() {
  const { apiFetch } = useFetch()
  return {
    ofContract: async (contractId: string) => (await apiFetch<ReceivableState[]>(`/contracts/${contractId}/receivables`)).data ?? [],
    list: async (filters: { state: ReceivableView; branchId?: string; page: number; limit: number }) => {
      const response = await apiFetch<ReceivableRow[]>('/receivables', { params: compactQuery({ ...filters }) }) as {
        data?: ReceivableRow[]; meta?: { total: number }; summary?: { outstanding: number; overdue: number }
      }
      return { rows: response.data ?? [], total: response.meta?.total ?? 0, summary: response.summary ?? { outstanding: 0, overdue: 0 } }
    },
    schedule: (contractId: string, items: { dueDate: string; amount: number }[], expectedPaidAmount: number) =>
      apiFetch(`/contracts/${contractId}/receivables`, { method: 'PUT', body: { items, expectedPaidAmount } }),
    move: (id: string, dueDate: string, reason: string) => apiFetch(`/receivables/${id}`, { method: 'PATCH', body: { dueDate, reason } }),
    writeOff: (id: string, reason: string, expectedOutstanding: string) =>
      apiFetch(`/receivables/${id}/write-off`, { method: 'POST', body: { reason, expectedOutstanding } })
  }
}
