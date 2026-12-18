/**
 * Branding SSR Plugin for Admin Web
 */
import { getBrandingHeadTags } from '@shared/utils/branding-ssr'

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('render:html', async (html, { event }) => {
    const config = useRuntimeConfig(event)
    const apiBaseUrl = config.public?.apiBaseUrl || 'http://localhost:8056'
    const slug = config.public?.tenantSlug || process.env.TENANT_SLUG || 'gym-nexus'
    const { styleTag, brandingScript } = await getBrandingHeadTags(apiBaseUrl, slug, 'admin')
    html.head.push(styleTag, brandingScript)
  })
})
