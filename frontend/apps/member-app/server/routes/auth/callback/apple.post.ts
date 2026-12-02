// Apple submits a cross-site form POST; return to the initiating tab's own origin.
// The fragment avoids putting the authorization code and first-login profile in request logs.
export default defineEventHandler(async (event) => {
  const form = await readBody<Record<string, unknown>>(event)
  const fields = new URLSearchParams()
  for (const key of ['state', 'code', 'user', 'error', 'error_description']) {
    const value = form?.[key]
    if (typeof value === 'string' && value.length <= 4096) fields.set(key, value)
  }
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'Referrer-Policy', 'no-referrer')
  return sendRedirect(event, `/auth/callback/apple#${fields}`, 303)
})
