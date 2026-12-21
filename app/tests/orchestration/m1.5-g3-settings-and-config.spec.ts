/* M1.5-G3 adversarial TDD suite (Bug 3: DSH native settings startup, persistence, policy propagation, and credential isolation):
 * - G3-A1: amadeus-live-studio/package.json declares full DSH client UI inject dependencies (including settings-general & plugin-manager);
 *          client.js registers settings.section (thunk label) + plugins.bundle.config and renders interactive form without stalling on !form.
 * - G3-A2: Host exports Config, persists via ctx.configEditor.edit() when present (honest persistenceSource fallback otherwise),
 *          and propagates saved settings via amadeus.modulateComponentPolicy() to cognition, turn-manager, sensory-stream, and stage-vad.
 * - G3-A3: Model selection init race never clears saved dshProvider/dshModel; secret fields/tokens are mechanically excluded from settings persistence.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const EXTERNAL_BUNDLE_ROOT = '<AMADEUS_STUDIO_ROOT>'

interface ExternalPluginModule {
  readonly name: string
  readonly Config?: {
    readonly '~standard': {
      readonly version: 1
      readonly vendor: string
      readonly validate: (value: unknown) => { readonly value: unknown } | { readonly issues: readonly { readonly message: string }[] }
    }
  }
  readonly apply: (ctx: Context, config?: Record<string, unknown>) => void
}

async function importBundle(bundleDirName: string): Promise<ExternalPluginModule> {
  const entry = join(EXTERNAL_BUNDLE_ROOT, bundleDirName, 'index.js')
  return (await import(pathToFileURL(entry).href)) as ExternalPluginModule
}

async function mountStudio(
  root: Context,
  studioMod: ExternalPluginModule,
  extraConfig: Record<string, unknown> = {},
): Promise<{ readonly port: number; readonly dispose: () => Promise<void> }> {
  let boundPort = 0
  let fork: { dispose(): Promise<void> } | null = null
  await new Promise<void>((resolve, reject) => {
    fork = root.plugin(studioMod, {
      autoListen: true,
      host: '127.0.0.1',
      port: 0,
      ...extraConfig,
      onListening: (addr: { port: number }) => {
        boundPort = addr.port
        resolve()
      },
      onError: reject,
    }) as unknown as { dispose(): Promise<void> }
  })
  return {
    port: boundPort,
    dispose: async () => {
      if (fork) await fork.dispose()
    },
  }
}

it('G3-A1: amadeus-live-studio declares complete DSH client inject deps and registers settings.section + plugins.bundle.config cleanly', () => {
  const pkgPath = join(EXTERNAL_BUNDLE_ROOT, 'amadeus-live-studio', 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    dsh?: { client?: { inject?: string[] } }
  }
  const injects = pkg.dsh?.client?.inject ?? []

  expect(injects).toContain('@deepseek-ai/dsh-client-ui-settings')
  expect(injects).toContain('@deepseek-ai/dsh-client-ui-settings-general')
  expect(injects).toContain('@deepseek-ai/dsh-client-ui-plugin-manager')
  expect(injects).toContain('@deepseek-ai/dsh-client-ui-sidebar-right')
  expect(injects).toContain('@deepseek-ai/dsh-client-ui-theme')
  expect(injects).toContain('@deepseek-ai/dsh-client-ui-permission-presets')
  expect(injects).toContain('@deepseek-ai/dsh-client-ui-model-selection')

  /* Execute real client.js in a minimal VM sandbox and inspect registered slots + initial Settings render. */
  const clientCode = readFileSync(join(EXTERNAL_BUNDLE_ROOT, 'amadeus-live-studio', 'client.js'), 'utf8')
  const registeredSlots: Array<{ meta: Record<string, unknown>; component: (...args: unknown[]) => unknown }> = []
  const loadedRef: { current: { apply?: (ctx: unknown) => void } | null } = { current: null }

  const mockReact = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({
      type,
      props: { ...(props ?? {}), children },
    }),
    useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
    useEffect: () => {},
    useCallback: (fn: unknown) => fn,
    useRef: (v: unknown) => ({ current: v }),
  }

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def: { factory: (req: (id: string) => unknown) => { apply?: (ctx: unknown) => void } }) {
          loadedRef.current = def.factory((id: string) => (id === 'react' ? mockReact : {}))
        },
      },
      addEventListener() {},
      removeEventListener() {},
      location: { origin: 'http://127.0.0.1:18420' },
    },
    document: { querySelectorAll: () => [] },
    navigator: {},
    URL,
    Blob,
    Uint8Array,
    Float32Array,
    DataView,
    ArrayBuffer,
    TextDecoder,
    console,
    Date,
    Math,
    btoa: (s: string) => Buffer.from(s, 'binary').toString('base64'),
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    fetch: () => new Promise(() => {}),
  }

  vm.runInNewContext(clientCode, sandbox)
  expect(loadedRef.current && typeof loadedRef.current.apply).toBe('function')

  const mockCtx = {
    slots: {
      inject(_name: string, fn: () => void) {
        fn()
      },
      register(meta: Record<string, unknown>, component: (...args: unknown[]) => unknown) {
        registeredSlots.push({ meta, component })
      },
    },
    effect() {},
    get() {
      return null
    },
    inject(_deps: string[], cb: (child: unknown) => void) {
      cb({
        layout: { registerMainPanel() {}, selectPanel() {} },
        sidebar: { registerPanelListItem() {} },
        slots: { inject() {}, register() {} },
        effect() {},
        get() {
          return null
        },
      })
    },
  }

  loadedRef.current!.apply!(mockCtx)

  const settingsSlot = registeredSlots.find((s) => s.meta.name === 'settings.section' && s.meta.id === 'amadeus')
  expect(settingsSlot).toBeDefined()
  /* DSH settings-general resolveSlotLabel supports thunk label; thunk prevents stale i18n/render crashes. */
  expect(typeof settingsSlot!.meta.label).toBe('function')

  const bundleConfigSlot = registeredSlots.find((s) => s.meta.name === 'plugins.bundle.config')
  expect(bundleConfigSlot).toBeDefined()

  /* Initial render (even before async /api/settings fetch resolves) MUST render interactive controls (not dead !form stall). */
  const renderedTree = JSON.stringify(settingsSlot!.component({}))
  expect(renderedTree).toContain('button')
  expect(renderedTree).toContain('select')
})

it('G3-A2: Host exports Config, persists via ctx.configEditor.edit(), propagates via modulateComponentPolicy(), and restores on restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-g3-settings-'))
  const settingsPath = join(dir, 'amadeus-settings.json')
  const ledgerPath = join(dir, 'chat-ledger.jsonl')

  const [cognitionMod, turnMod, sensoryMod, vadMod, studioMod] = await Promise.all([
    importBundle('amadeus-cognition'),
    importBundle('amadeus-turn-manager'),
    importBundle('amadeus-sensory-stream'),
    importBundle('amadeus-stage-vad'),
    importBundle('amadeus-live-studio'),
  ])

  /* Host plugin MUST export Standard Schema v1 Config descriptor for DSH/Cordis config alignment. */
  expect(studioMod.Config).toBeDefined()
  expect(studioMod.Config!['~standard'].version).toBe(1)

  const configEditorCalls: Array<{ entryId: string; result: Record<string, unknown> }> = []
  const persistedConfigEntries = new Map<string, Record<string, unknown>>()

  const root = new Context()
  try {
    const untypedRoot = root as unknown as {
      provide(n: string): void
      set(n: string, v: unknown): void
    }
    untypedRoot.provide('configEditor')
    untypedRoot.set('configEditor', {
      edit: async (entryId: string, fn: (draft: Record<string, unknown>) => Record<string, unknown> | void) => {
        const current = { ...(persistedConfigEntries.get(entryId) ?? {}) }
        const returned = fn(current)
        const next = returned && typeof returned === 'object' ? returned : current
        persistedConfigEntries.set(entryId, next)
        configEditorCalls.push({ entryId, result: { ...next } })
        return next
      },
    })

    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    await root.plugin(cognitionMod)
    await root.plugin(turnMod)
    await root.plugin(sensoryMod)
    await root.plugin(vadMod)

    const studio1 = await mountStudio(root, studioMod, { settingsPath, chatLedgerPath: ledgerPath })
    const base1 = `http://127.0.0.1:${studio1.port}`

    const postRes = await fetch(`${base1}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personaName: '红莉栖-G3',
        personaStyle: '干脆利落直接给结论',
        doNotDisturb: true,
        proactiveCooldownMs: 120000,
        proactiveRestraint: 'quiet',
        screenObserveEnabled: false,
        vadThreshold: 0.085,
        ttsSpeed: 1.15,
      }),
    })
    expect(postRes.status).toBe(200)
    const saved = (await postRes.json()) as {
      ok: boolean
      persistenceSource?: string
      settings: Record<string, unknown>
      propagatedPolicies?: Record<string, { ok: boolean }>
    }
    expect(saved.ok).toBe(true)
    expect(saved.persistenceSource).toBe('config-editor+file')
    expect(configEditorCalls.length).toBe(1)
    expect(configEditorCalls[0]!.entryId).toBe('amadeus-live-studio')

    /* Real runtime propagation via amadeus.modulateComponentPolicy() MUST have updated live components! */
    expect(saved.propagatedPolicies).toBeDefined()
    expect(saved.propagatedPolicies!['amadeus-speech-composer']?.ok).toBe(true)
    expect(saved.propagatedPolicies!['amadeus-turn-manager']?.ok).toBe(true)
    expect(saved.propagatedPolicies!['amadeus-screen-observer-in']?.ok).toBe(true)
    expect(saved.propagatedPolicies!['amadeus-voice-vad']?.ok).toBe(true)

    const turnEngine = root.amadeus.getRuntimeHandle<{ getPolicy(): { doNotDisturb: boolean; cooldownMs: number } }>(
      'duplex:turn-manager',
    )!
    expect(turnEngine.getPolicy().doNotDisturb).toBe(true)
    expect(turnEngine.getPolicy().cooldownMs).toBe(120000)

    const sensoryCtrl = root.amadeus.getRuntimeHandle<{
      metrics(): { screenPolicy: { enabled: boolean } }
    }>('sensory:stream-controller')!
    expect(sensoryCtrl.metrics().screenPolicy.enabled).toBe(false)

    const vadCtrl = root.amadeus.getRuntimeHandle<{
      metrics(): { vadEnergyThreshold?: number }
    }>('voice:stage-vad')!
    expect(vadCtrl.metrics().vadEnergyThreshold).toBeCloseTo(0.085, 3)

    /* Restart studio bridge and confirm full persistence restoration. */
    await studio1.dispose()
    const studio2 = await mountStudio(root, studioMod, { settingsPath, chatLedgerPath: ledgerPath })
    const base2 = `http://127.0.0.1:${studio2.port}`

    const reloaded = (await (await fetch(`${base2}/api/settings`)).json()) as {
      ok: boolean
      settings: Record<string, unknown>
    }
    expect(reloaded.ok).toBe(true)
    expect(reloaded.settings.personaName).toBe('红莉栖-G3')
    expect(reloaded.settings.doNotDisturb).toBe(true)
    expect(reloaded.settings.proactiveCooldownMs).toBe(120000)
    expect(reloaded.settings.screenObserveEnabled).toBe(false)
    expect(reloaded.settings.vadThreshold).toBe(0.085)
    expect(reloaded.settings.ttsSpeed).toBe(1.15)

    await studio2.dispose()
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('G3-A3: model selection init race never clears saved dshProvider/dshModel and credentials stay physically isolated from settings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amadeus-g3-iso-'))
  const settingsPath = join(dir, 'amadeus-settings.json')
  const ledgerPath = join(dir, 'chat-ledger.jsonl')
  const studioMod = await importBundle('amadeus-live-studio')

  const root = new Context()
  try {
    await root.plugin(AmadeusOrchestrationService, { principalId: 'local-user', personaId: 'amadeus' })
    const studio = await mountStudio(root, studioMod, { settingsPath, chatLedgerPath: ledgerPath })
    const base = `http://127.0.0.1:${studio.port}`

    /* 1. Persist explicit dshProvider / dshModel selection. */
    const save1 = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        llmMode: 'dsh-auto',
        dshProvider: 'deepseek-account',
        dshModel: 'deepseek-chat',
      }),
    })
    expect(save1.status).toBe(200)
    const j1 = (await save1.json()) as { settings: Record<string, unknown>; persistenceSource?: string }
    expect(j1.settings.dshProvider).toBe('deepseek-account')
    expect(j1.settings.dshModel).toBe('deepseek-chat')
    /* Without ctx.configEditor, persistenceSource MUST honestly report file-fallback (not pretend config-editor). */
    expect(j1.persistenceSource).toBe('file-fallback')

    /* 2. Simulate unloaded model dropdown posting empty dshProvider/dshModel alongside another setting change (without clearDshModel: true). */
    const save2 = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vadThreshold: 0.06,
        dshProvider: '',
        dshModel: '',
      }),
    })
    expect(save2.status).toBe(200)
    const j2 = (await save2.json()) as { settings: Record<string, unknown> }
    expect(j2.settings.dshProvider).toBe('deepseek-account')
    expect(j2.settings.dshModel).toBe('deepseek-chat')
    expect(j2.settings.vadThreshold).toBe(0.06)

    /* 3. Explicit clearDshModel: true still allows switching back to auto model. */
    const save3 = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clearDshModel: true,
        dshProvider: '',
        dshModel: '',
      }),
    })
    expect(save3.status).toBe(200)
    const j3 = (await save3.json()) as { settings: Record<string, unknown> }
    expect(j3.settings.dshProvider).toBe('')
    expect(j3.settings.dshModel).toBe('')

    /* 4. Credentials physical isolation: secret fields & tokens MUST NEVER enter persisted settings or disk file. */
    const secretApiKey = 'sk-live-secret001122334455667788'
    const secretFish = 'sk-fish-abcdef998877665544'
    const saveSecrets = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: secretApiKey,
        fishAudioKey: secretFish,
        deepseekApiKey: secretApiKey,
        token: 'ghp_1234567890abcdefghijklmnopqrstuv',
        personaStyle: `保持简短自然，绝不泄露 ${secretApiKey}`,
      }),
    })
    expect(saveSecrets.status).toBe(200)
    const jSec = (await saveSecrets.json()) as {
      ok: boolean
      settings: Record<string, unknown>
      rejectedSecretFields?: string[]
    }
    expect(jSec.ok).toBe(true)
    expect(Array.isArray(jSec.rejectedSecretFields)).toBe(true)
    expect(jSec.rejectedSecretFields).toContain('apiKey')
    expect(jSec.rejectedSecretFields).toContain('fishAudioKey')
    expect(jSec.settings.apiKey).toBeUndefined()
    expect(jSec.settings.fishAudioKey).toBeUndefined()
    expect(String(jSec.settings.personaStyle)).not.toContain(secretApiKey)

    expect(existsSync(settingsPath)).toBe(true)
    const diskText = readFileSync(settingsPath, 'utf8')
    expect(diskText).not.toContain(secretApiKey)
    expect(diskText).not.toContain(secretFish)
    expect(diskText).not.toContain('ghp_')

    /* 5. Verify studio.html retains pending saved model selection across loadDshModels() completion. */
    const studioHtml = readFileSync(join(EXTERNAL_BUNDLE_ROOT, 'amadeus-live-studio', 'web', 'studio.html'), 'utf8')
    expect(studioHtml).toContain('dshModelsLoaded')

    await studio.dispose()
  } finally {
    await root.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
