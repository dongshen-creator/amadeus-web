/* @local/amadeus/core/router-guard — Lightweight non-Service preset plugin enforcing 5s foreground budget
 * inside the amadeus-router @deepseek-ai/dsh-agent-preset (zero leakedServices). */
import { applyRouterForegroundGuard } from './lib/orchestration/core-plugin.js'

export const name = 'amadeus-router-guard'
export const inject = ['tools']

export function apply(ctx, config) {
  const dispose = applyRouterForegroundGuard(ctx, { presetId: 'amadeus-router', ...(config || {}) })
  if (ctx && typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'amadeus:router-guard')
  }
}
