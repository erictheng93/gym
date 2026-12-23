import { expect, it } from 'vitest'
import { scrubSentryUrls } from './sentryScrub'

it('removes URL values from every part of an event and keeps the rest', () => {
  const metadata: Record<string, unknown> = {}
  metadata.self = metadata
  const event = scrubSentryUrls({
    message: 'Failed: https://app.test/auth/reset-password?token=SECRET was refused, why? #3',
    request: { url: 'https://app.test/auth/reset-password?token=SECRET&x=1' },
    breadcrumbs: [
      { category: 'navigation', data: { from: '/auth/reset-password?token=SECRET', to: '/login' } },
      { category: 'fetch', data: { url: '/api/members?search=SECRET', status_code: 500 } },
    ],
    spans: [{ description: 'GET /cb#access_token=SECRET', data: { 'http.query': '?code=SECRET' } }],
    sdkProcessingMetadata: metadata,
  })

  const { sdkProcessingMetadata, ...sent } = event
  expect(JSON.stringify(sent)).not.toContain('SECRET')
  expect(event.message).toBe('Failed: https://app.test/auth/reset-password was refused, why? #3')
  expect(event.breadcrumbs[0]!.data).toEqual({ from: '/auth/reset-password', to: '/login' })
  expect(event.breadcrumbs[1]!.data).toEqual({ url: '/api/members', status_code: 500 })
  expect(sdkProcessingMetadata).toBe(metadata)
})

it('removes the search terms that streamed spans carry as bare attributes', () => {
  const span = scrubSentryUrls({
    name: 'GET /api/members',
    attributes: {
      'url.full': 'https://api.test/api/members?search=SECRET&page=1', 'url.query': 'search=SECRET&page=1',
      'url.fragment': 'SECRET', 'query.search': 'SECRET', 'url.path': '/api/members', 'http.request.method': 'GET',
    },
  })
  expect(span).toEqual({
    name: 'GET /api/members',
    attributes: { 'url.full': 'https://api.test/api/members', 'url.path': '/api/members', 'http.request.method': 'GET' },
  })
})
