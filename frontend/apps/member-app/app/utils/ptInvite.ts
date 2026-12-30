import { z } from 'zod'

const key = 'pt_invite'
const uuid = z.uuid()

export const ptInviteId = (value: unknown) => uuid.safeParse(value).data
export const ptInvitePath = (id: string) => '/bookings?join=' + id

export function savePtInvite(value: unknown) {
  const id = ptInviteId(value)
  if (!id) return
  try {
    sessionStorage.setItem(key, id)
  } catch {
    // Storage may be blocked by an in-app browser. Login should still work.
  }
}

export function pendingPtInvite(consume = false) {
  try {
    const id = sessionStorage.getItem(key)
    if (consume && id) sessionStorage.removeItem(key)
    return ptInviteId(id)
  } catch {
    return undefined
  }
}
