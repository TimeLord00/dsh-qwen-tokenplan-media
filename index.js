import { ConfigStore } from './src/store.js'
import { registerTools } from './src/tools.js'
import { registerRoutes } from './src/routes.js'

export const name = 'dsh-qwen-tokenplan-media'

// The media tools need the tool registry and credentials; the settings panel
// talks to the authenticated same-origin HTTP routes on the web server.
export const inject = ['tools', 'webServer', 'credentials']

export function apply(ctx) {
  const store = new ConfigStore()
  ctx.effect(() => registerTools(ctx, store))
  try {
    const disposeRoutes = registerRoutes(ctx, store)
    ctx.effect(() => disposeRoutes)
  } catch (error) {
    // Do not abort the whole host when an older host lacks the webServer API;
    // model-facing tools still work without the settings HTTP routes.
    ctx.logger?.warn?.('dsh-qwen-tokenplan-media: settings routes unavailable', error?.message || String(error))
  }
}
