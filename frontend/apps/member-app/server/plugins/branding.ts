/**
 * Branding SSR Plugin for Member App
 */
import { getBrandingHeadTags } from '@shared/utils/branding-ssr'

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('render:html', async (html, { event }) => {
    const config = useRuntimeConfig(event)
    const apiBaseUrl = config.public?.apiBaseUrl || 'http://localhost:8056'
    const slug = config.public?.tenantSlug || process.env.TENANT_SLUG || 'gym-nexus'
    const { styleTag, brandingScript, launchName } = await getBrandingHeadTags(apiBaseUrl, slug, 'member')
    html.head.push(styleTag, brandingScript)
    // Only client-rendered pages have it (packages/ui/launch-screen.html)
    html.body = html.body.map(chunk => chunk.replace('>GymNexus</span>', () => `>${launchName}</span>`))
  })
})
