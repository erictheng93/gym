import { scrubSentryUrls } from '@shared/utils/sentryScrub'
import type { User } from '~/composables/useAuthV2'

export default defineNuxtPlugin(nuxtApp => {
  const config = useRuntimeConfig()
  if (!config.public.sentryDsn) return

  const router = useRouter()
  const user = useState<User | null>('auth_user')
  nuxtApp.hook('app:mounted', () => {
    void initialize().catch(error => console.warn('[Sentry] Initialization failed', error))
  })

  async function initialize() {
    const Sentry = await import('@sentry/vue')
    // Initialize Sentry
    Sentry.init({
      app: nuxtApp.vueApp,
      dsn: config.public.sentryDsn,
      environment: config.public.sentryEnvironment,

      // Performance monitoring
      tracesSampleRate: config.public.sentryEnvironment === 'production' ? 0.1 : 1.0,

      // Session replay (only in production)
      replaysSessionSampleRate: config.public.sentryEnvironment === 'production' ? 0.1 : 0,
      replaysOnErrorSampleRate: 1.0,

      // Error filtering
      beforeSend(event, hint) {
        const error = hint.originalException

        // Filter out expected authentication errors
        if (error instanceof Error) {
          // Skip auth-related errors that happen during normal checkAuth flow
          if (
            error.message?.includes('INVALID_TOKEN') ||
            error.message?.includes('TOKEN_EXPIRED') ||
            error.message?.includes('INVALID_CREDENTIALS')
          ) {
            return null
          }

          // Skip network errors during auth check (expected when session expired)
          if (error.message?.includes('fetch') && error.message?.includes('401')) {
            return null
          }
        }

        return scrubSentryUrls(event)
      },
      // Spans are streamed by default, which skips beforeSendTransaction.
      beforeSendSpan: scrubSentryUrls,

      // Integrations
      integrations: [
        Sentry.browserTracingIntegration({
          router,
        }),
        Sentry.replayIntegration({
          maskAllText: true,
          blockAllMedia: true,
          beforeAddRecordingEvent: scrubSentryUrls,
        }),
      ],

      // Additional config
      debug: config.public.sentryEnvironment !== 'production',
    })
    nuxtApp.provide('sentry', Sentry)
    watch(user, current => Sentry.setUser(current ? { id: current.id, email: current.email } : null), { immediate: true })
  }
})
