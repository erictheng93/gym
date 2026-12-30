import { todayTaipei } from '~/utils/resign-date'

/** The end date of a class pack is the last day it can be refunded without a stated reason; the server enforces it. */
export const pastRefundDeadline = (contract: { endDate: string; planType?: string | null } | null | undefined, date = todayTaipei()) =>
  contract?.planType === 'COUNT_BASED' && contract.endDate < date
