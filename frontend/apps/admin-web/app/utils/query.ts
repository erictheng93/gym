/** Strip undefined and empty-string query values before passing params to apiFetch */
export function compactQuery(params: Record<string, string | number | undefined>): Record<string, string | number> {
  const query: Record<string, string | number> = {}
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query[key] = value
  }
  return query
}
