/* Unified @local/amadeus root entry.
 * 1. In DSH Desktop (via cordis.patch.yml with config.mountHostModules === false), @local/amadeus/core
 *    and all modular subpath components are already mounted inside the amadeus-components cordis:group.
 *    This root row acts purely as DSH's official Web UI client-loader anchor (dsh-doc-skill/references/ui-plugin.md)
 *    so DSH activates package.json dsh.client (bundles/amadeus/client.js -> sidebar.panellist + main + settings)
 *    with ZERO duplicate host mounting and ZERO async microtask race.
 * 2. When mounted standalone without cordis.patch.yml (e.g. direct unit tests), it mounts all internal
 *    core, component, and gateway modules cleanly.
 */
import * as coreMod from './core/index.js'
import * as micInMod from './components/input/mic-in/index.js'
import * as vadMod from './components/input/vad/index.js'
import * as asrMod from './components/input/asr/index.js'
import * as sensoryVisionMod from './components/input/sensory-vision/index.js'
import * as telemetryMod from './components/input/telemetry/index.js'
import * as cognitionMod from './components/processing/cognition/index.js'
import * as turnManagerMod from './components/processing/turn-manager/index.js'
import * as sessionOrchestratorMod from './components/processing/session-orchestrator/index.js'
import * as ttsMod from './components/output/tts/index.js'
import * as speakerMod from './components/output/speaker/index.js'
import * as avatarLive2dMod from './components/output/avatar-live2d/index.js'
import * as gatewayMod from './surfaces/gateway/index.js'

export const name = 'amadeus'

const BUILTIN_COMPONENT_MODULES = [
  micInMod,
  vadMod,
  asrMod,
  sensoryVisionMod,
  telemetryMod,
  cognitionMod,
  turnManagerMod,
  sessionOrchestratorMod,
  ttsMod,
  speakerMod,
  avatarLive2dMod,
]

export function apply(ctx, config = {}) {
  const cfg = config && typeof config === 'object' ? config : {}
  if (cfg.mountHostModules === false) {
    /* Pure DSH Web UI client-loader anchor: host modules are mounted by cordis:group subpath rows. */
    return
  }

  ctx.plugin(coreMod, {
    principalId: typeof cfg.principalId === 'string' && cfg.principalId ? cfg.principalId : 'local-user',
    personaId: typeof cfg.personaId === 'string' && cfg.personaId ? cfg.personaId : 'amadeus',
  })
  for (const mod of BUILTIN_COMPONENT_MODULES) {
    ctx.plugin(mod, {})
  }
  ctx.plugin(gatewayMod, {
    ...cfg,
    configEntryId: 'amadeus',
  })
}
