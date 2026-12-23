// Any query string or fragment that carries values: `?token=…`, `#access_token=…`
const URL_VALUES = /[?#][\w%.[\]-]+=[^\s"'\\]*/g

/**
 * Removes URL parameters everywhere in a Sentry payload: reset links and OAuth
 * callbacks carry live tokens, and Sentry copies the URL into the request,
 * navigation breadcrumbs, spans and replays alike.
 */
export function scrubSentryUrls<T extends object>(payload: T): T {
  // SDK bookkeeping: never sent, and may be circular
  const { sdkProcessingMetadata, ...sent } = payload as T & { sdkProcessingMetadata?: unknown }
  const scrubbed = JSON.parse(JSON.stringify(sent).replace(URL_VALUES, ''))
  return sdkProcessingMetadata ? { ...scrubbed, sdkProcessingMetadata } : scrubbed
}
