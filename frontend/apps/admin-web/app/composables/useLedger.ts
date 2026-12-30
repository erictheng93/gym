import { useFetch } from '~/composables/core/useFetch'
import { compactQuery } from '~/utils/query'
import { unconfirmedRequest } from '~/utils/unconfirmed-request'

export type LedgerDirection = 'INCOME' | 'EXPENSE'
export type LedgerStatus = 'PENDING' | 'CONFIRMED' | 'VOIDED'

/** A ledger entry, or a contract payment shown read-only beside them */
export interface LedgerRow {
  source: 'LEDGER' | 'CONTRACT'
  id: string
  branchId: string
  branchName: string
  direction: LedgerDirection | 'REFUND'
  category: string
  amount: string
  description: string | null
  entryDate: string
  paymentMethod: string
  status: LedgerStatus
  voidReason: string | null
  contractId: string | null
  contractNo: string | null
  memberName: string | null
}

export interface LedgerSummary {
  contractIncome: number
  contractRefund: number
  otherIncome: number
  expense: number
  net: number
  pendingIncome: number
  pendingExpense: number
}

export interface LedgerFilters {
  branchId?: string
  from?: string
  to?: string
  direction?: string
  category?: string
  method?: string
  status?: string
}

export interface LedgerInput {
  direction: LedgerDirection
  category: string
  amount: number
  description: string
  entryDate: string
  paymentMethod: string
}

export function useLedger() {
  const { apiFetch } = useFetch()
  return {
    list: async (filters: LedgerFilters & { page: number; limit: number }) => {
      const response = await apiFetch<LedgerRow[]>('/ledger', { params: compactQuery({ ...filters }) }) as { data?: LedgerRow[]; meta?: { total: number } }
      return { rows: response.data ?? [], total: response.meta?.total ?? 0 }
    },
    summary: async (scope: Pick<LedgerFilters, 'branchId' | 'from' | 'to'>) => {
      const { data } = await apiFetch<LedgerSummary>('/ledger/summary', { params: compactQuery({ ...scope }) })
      if (!data) throw new Error('無法取得收支合計')
      return data
    },
    create: async (body: LedgerInput & { branchId: string; status: 'PENDING' | 'CONFIRMED' }) => {
      const { key, confirm } = await unconfirmedRequest('/ledger', body)
      await apiFetch('/ledger', { method: 'POST', body, headers: { 'Idempotency-Key': key } })
      confirm()
    },
    update: (id: string, body: LedgerInput) => apiFetch(`/ledger/${id}`, { method: 'PATCH', body }),
    /** Sends what the row showed: the server refuses when someone changed it since */
    confirmEntry: (row: LedgerRow) => apiFetch(`/ledger/${row.id}`, {
      method: 'PATCH', body: { status: 'CONFIRMED', expected: { amount: Number(row.amount), direction: row.direction } }
    }),
    voidEntry: (id: string, reason: string, expectedStatus: LedgerStatus) =>
      apiFetch(`/ledger/${id}/void`, { method: 'POST', body: { reason, expectedStatus } })
  }
}
