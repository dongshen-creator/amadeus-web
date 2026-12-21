/* @local/amadeus/surfaces/gateway — Thin HTTP/WS/SSE gateway connecting UI & Desk-Pet surfaces to ctx.amadeus. */
import * as liveStudioMod from 'file:///D:/plugin%20in%20amadeus/amadeus-live-studio/index.js'

export const name = 'amadeus-surfaces-gateway'
export const Config = liveStudioMod.Config

export function apply(ctx, config = {}) {
  const cfg = config && typeof config === 'object' ? config : {}
  return liveStudioMod.apply(ctx, {
    autoListen: cfg.autoListen !== false,
    ...(typeof cfg.host === 'string' ? { host: cfg.host } : {}),
    ...(typeof cfg.port === 'number' ? { port: cfg.port } : {}),
    ...(cfg.settings ? { settings: cfg.settings } : {}),
    ...(cfg.studio && typeof cfg.studio === 'object' ? cfg.studio : {}),
    configEntryId: typeof cfg.configEntryId === 'string' && cfg.configEntryId ? cfg.configEntryId : 'amadeus-gateway',
  })
}
