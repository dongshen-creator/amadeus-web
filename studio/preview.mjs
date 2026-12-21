/* Standalone local preview launcher booting the real Cordis Context, AmadeusOrchestrationService,
   all modular Amadeus stage/cognition/avatar/text bundles, and Amadeus Live Studio on http://127.0.0.1:18420. */
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const EXTERNAL_ROOT = join(__dirname, '..')
const CORE_ROOT = process.env.AMADEUS_CORE_ROOT || '<AMADEUS_REPO>\\app'
const PORT = Number(process.env.AMADEUS_STUDIO_PORT || 18420)
const HOST = process.env.AMADEUS_STUDIO_HOST || '127.0.0.1'

const cordisMod = await import(pathToFileURL(join(CORE_ROOT, 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js')).href)
const hostServiceMod = await import(pathToFileURL(join(CORE_ROOT, 'lib', 'orchestration', 'host-service.js')).href)
const micMod = await import(pathToFileURL(join(EXTERNAL_ROOT, 'amadeus-stage-mic-in', 'index.js')).href)
const vadMod = await import(pathToFileURL(join(EXTERNAL_ROOT, 'amadeus-stage-vad', 'index.js')).href)
const asrMod = await import(pathToFileURL(join(EXTERNAL_ROOT, 'amadeus-stage-asr', 'index.js')).href)
const ttsMod = await import(pathToFileURL(join(EXTERNAL_ROOT, 'amadeus-stage-tts', 'index.js')).href)
const speakerMod = await import(pathToFileURL(join(EXTERNAL_ROOT, 'amadeus-stage-speaker', 'index.js')).href)
const turnMod = await import(pathToFileURL(join(EXTERNAL_ROOT, 'amadeus-turn-manager', 'index.js')).href)
const sensoryMod = await import(pathToFileURL(join(EXTERNAL_ROOT, 'amadeus-sensory-stream', 'index.js')).href)
const cognitionMod = await import(pathToFileURL(join(EXTERNAL_ROOT, 'amadeus-cognition', 'index.js')).href)
const avatarMod = await import(pathToFileURL(join(EXTERNAL_ROOT, 'amadeus-avatar-vision', 'index.js')).href)
const textMod = await import(pathToFileURL(join(EXTERNAL_ROOT, 'amadeus-sample-text', 'index.js')).href)
const studioMod = await import(pathToFileURL(join(__dirname, 'index.js')).href)

const Context = cordisMod.Context
const AmadeusOrchestrationService = hostServiceMod.default

const root = new Context()
await root.plugin(AmadeusOrchestrationService, {
  principalId: 'local-user',
  personaId: 'amadeus',
})
await root.plugin(micMod)
await root.plugin(vadMod)
await root.plugin(asrMod)
await root.plugin(ttsMod)
await root.plugin(speakerMod)
await root.plugin(turnMod)
await root.plugin(sensoryMod)
await root.plugin(cognitionMod)
await root.plugin(avatarMod)
await root.plugin(textMod)

await new Promise((resolve, reject) => {
  void root.plugin(studioMod, {
    autoListen: true,
    host: HOST,
    port: PORT,
    onListening(addr) {
      const boundPort = typeof addr === 'object' && addr ? addr.port : PORT
      console.log(`AMADEUS_STUDIO_READY http://${HOST}:${boundPort}/ (components=${root.amadeus.registeredComponentCount()})`)
      resolve()
    },
    onError: reject,
  })
})

const shutdown = async () => {
  await root.fiber.dispose()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
