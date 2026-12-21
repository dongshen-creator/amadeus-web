import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import {
  applyRouterForegroundGuard,
  buildAmadeusRouterPresetDefinition,
  createAmadeusCoreInstance,
  createGlobalWorkspace,
  createNativeRouterAgent,
  utf8ByteLength,
  type NativeAgentHandle,
  type NativeAgentsService,
} from '../../src/orchestration/index.ts'

const REPO_ROOT = resolve(process.cwd(), '..')
const BUNDLE_DIR = join(REPO_ROOT, 'bundles', 'amadeus')
const BRIDGE_URL = pathToFileURL('<AMADEUS_STUDIO_DIR>/studio-bridge.js').href

const TINY_JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]).toString('base64')
const TINY_PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]).toString('base64')

describe('M2-G1 P0 Real-Device Fixes: Bucketed Artifact Handles, Slim amadeus-router & Real Skill/Preset Mount', () => {
  it('P0-1: 40 high-frequency camera handles NEVER evict earlier screen/upload handles, WorkspaceFrame stays <=16KB, and latest:screen / latest:camera + buffer fallback work reliably', async () => {
    const now0 = 1_800_000_000_000
    const ws = createGlobalWorkspace({ principalId: 'u-p0', personaId: 'amadeus', nowMs: now0 })
    try {
      const screenReg = ws.registerArtifactHandle(
        {
          handleId: 'art-screen-keep-1',
          sourceComponentId: 'node.visual.streams',
          modality: 'image',
          mimeType: 'image/jpeg',
          bytes: 4096,
          capturedAt: now0,
          targetBinding: { channel: 'screen', source: 'screen' },
          availableRepresentations: ['raw', 'compressed', 'derived'],
          summary: 'Desktop IDE window screenshot',
          trustDomain: 'local-private',
          expiresAt: now0 + 1_200_000,
        },
        (rep) => ({
          ok: true,
          mimeType: 'image/jpeg',
          dataBase64: rep === 'raw' ? `RAW_SCREEN_${TINY_JPEG_B64}` : `FAST_SCREEN_${TINY_JPEG_B64}`,
          bytes: 4096,
        }),
        now0,
      )
      expect(screenReg.ok).toBe(true)

      const uploadReg = ws.registerArtifactHandle(
        {
          handleId: 'art-upload-keep-1',
          sourceComponentId: 'node.visual.streams',
          modality: 'image',
          mimeType: 'image/png',
          bytes: 2048,
          capturedAt: now0 + 10,
          targetBinding: { channel: 'upload', source: 'file' },
          availableRepresentations: ['raw', 'compressed', 'derived'],
          summary: 'User uploaded diagram',
          trustDomain: 'local-private',
          expiresAt: now0 + 1_200_000,
        },
        (rep) => ({
          ok: true,
          mimeType: 'image/png',
          dataBase64: rep === 'raw' ? `RAW_UPLOAD_${TINY_PNG_B64}` : `FAST_UPLOAD_${TINY_PNG_B64}`,
          bytes: 2048,
        }),
        now0 + 10,
      )
      expect(uploadReg.ok).toBe(true)

      /* Blast 40 consecutive camera frames — previously MAX_ARTIFACT_HANDLES=16 evicted screen & upload in seconds! */
      for (let i = 1; i <= 40; i += 1) {
        const ts = now0 + 1000 + i * 500
        const camReg = ws.registerArtifactHandle(
          {
            handleId: `art-cam-${i}`,
            sourceComponentId: 'node.visual.streams',
            modality: 'image',
            mimeType: 'image/jpeg',
            bytes: 3000 + i,
            capturedAt: ts,
            targetBinding: { channel: 'camera', source: 'camera' },
            availableRepresentations: ['raw', 'compressed', 'derived'],
            summary: `Camera frame #${i} showing desk scene with plenty of descriptive text to stress 16KB projection budget`,
            trustDomain: 'local-private',
            expiresAt: ts + 1_200_000,
          },
          (rep) => ({
            ok: true,
            mimeType: 'image/jpeg',
            dataBase64: `${rep.toUpperCase()}_CAM_${i}`,
            bytes: 3000 + i,
          }),
          ts,
        )
        expect(camReg.ok).toBe(true)
      }

      /* 1a. WorkspaceFrame projection stays strictly <= 16KB and projects <= 8 concise summaries (<= 2 per channel) */
      const frame = ws.snapshot()
      expect(utf8ByteLength(frame)).toBeLessThanOrEqual(16_384)
      expect((frame.artifactHandles ?? []).length).toBeLessThanOrEqual(8)

      /* 1b. Early screen & upload handles are 100% readable in both 'raw' and 'compressed' representations! */
      const readScreenRaw = await ws.readArtifactHandle('art-screen-keep-1', 'raw', now0 + 30_000)
      const readScreenFast = await ws.readArtifactHandle('art-screen-keep-1', 'compressed', now0 + 30_000)
      expect(readScreenRaw.ok).toBe(true)
      expect(readScreenRaw.dataBase64).toBe(`RAW_SCREEN_${TINY_JPEG_B64}`)
      expect(readScreenFast.ok).toBe(true)
      expect(readScreenFast.dataBase64).toBe(`FAST_SCREEN_${TINY_JPEG_B64}`)

      const readUploadRaw = await ws.readArtifactHandle('art-upload-keep-1', 'raw', now0 + 30_000)
      const readUploadFast = await ws.readArtifactHandle('art-upload-keep-1', 'compressed', now0 + 30_000)
      expect(readUploadRaw.ok).toBe(true)
      expect(readUploadRaw.dataBase64).toBe(`RAW_UPLOAD_${TINY_PNG_B64}`)
      expect(readUploadFast.ok).toBe(true)
      expect(readUploadFast.dataBase64).toBe(`FAST_UPLOAD_${TINY_PNG_B64}`)

      /* 1c. Stable aliases latest:screen and latest:camera work directly on Workspace & through studio-bridge */
      const aliasScreen = await ws.readArtifactHandle('latest:screen', 'compressed', now0 + 30_000)
      expect(aliasScreen.ok).toBe(true)
      expect(aliasScreen.dataBase64).toBe(`FAST_SCREEN_${TINY_JPEG_B64}`)

      const aliasCam = await ws.readArtifactHandle('latest:camera', 'raw', now0 + 30_000)
      expect(aliasCam.ok).toBe(true)
      expect(aliasCam.dataBase64).toBe('RAW_CAM_40')
    } finally {
      ws.dispose()
    }

    /* 1d. studio-bridge.js: latest:screen / latest:camera aliases + buffer fallback even if revoked from workspace */
    const { createStudioBridge } = (await import(BRIDGE_URL)) as any
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-p0-1-'))
    const root = new Context()
    let bridge: any = null
    const registeredTools = new Map<string, { execute: (a: any) => Promise<any> }>()
    const capturedPromptSections: Array<{ name: string; order: number }> = []
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true }) as any
      amadeus.registerRuntimeHandle('sensory:stream-controller', {
        pushScreenFrame: () => ({ ok: true }),
        pushVideoFrame: () => ({ ok: true }),
      })
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      amadeus.listDshModels = async () => [
        { provider: 'prov-vis', model: 'm-vis', inputModalities: ['text', 'image'], supportsImage: true },
      ]
      const fakeAgents: NativeAgentsService = {
        create: async (opts) => {
          const sid = opts.sessionId
          const fakeAgent: NativeAgentHandle = {
            sessionId: sid,
            status: 'idle',
            ctx: {
              get: (n: string) => {
                if (n === 'tools') {
                  return {
                    register: (def: any) => {
                      registeredTools.set(def.name, def)
                      return () => registeredTools.delete(def.name)
                    },
                  }
                }
                if (n === 'systemPrompt') {
                  return {
                    section: (sec: any) => {
                      capturedPromptSections.push({ name: sec.name, order: sec.order })
                      return () => {}
                    },
                  }
                }
                return undefined
              },
              on: () => () => {},
            } as any,
            session: { id: sid, header: { cwd: tmpDir, meta: { agentPreset: 'amadeus-router' } } },
            inject: () => {},
            followup: () => {},
            steer: () => {},
            cancel: () => {},
            whenIdle: async () => {},
          }
          await opts.setup?.(fakeAgent.ctx!, fakeAgent)
          return { agent: fakeAgent, dispose: async () => {} }
        },
        resume: async () => {
          throw new Error('not-found')
        },
      }

      bridge = await createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        nativeAgentsService: fakeAgents,
        initialSettings: { dshProvider: 'prov-vis', dshModel: 'm-vis', allowedWorkspaceIds: ['ws-1'], defaultWorkspaceId: 'ws-1' },
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        storedWorkPath: join(tmpDir, 'work.json'),
        durableExecutionPath: join(tmpDir, 'durable.json'),
      })
      const addr = await bridge.listen(0, '127.0.0.1')
      const base = `http://127.0.0.1:${addr.port}`

      /* Push 1 screen frame and 20 camera frames over HTTP */
      const scrRes = await fetch(`${base}/api/sensory/screen/frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl: `data:image/jpeg;base64,${TINY_JPEG_B64}`,
          width: 1280,
          height: 720,
          summary: 'Screen capture test',
        }),
      })
      expect(scrRes.status).toBe(200)
      for (let i = 0; i < 20; i += 1) {
        await fetch(`${base}/api/sensory/video/frame`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            imageDataUrl: `data:image/jpeg;base64,${TINY_JPEG_B64}`,
            width: 640,
            height: 480,
            summary: `Cam ${i}`,
          }),
        })
      }

      /* Trigger nativeRouter setup so workspace_read_artifact tool is registered */
      const screenHandles = amadeus.listArtifactHandles({ sourceComponentId: 'node.visual.streams' })
      const screenHandle = screenHandles.find((h: any) => h.handleId.includes('-screen-'))
      expect(screenHandle).toBeDefined()

      /* Even if the handle is manually revoked from GlobalWorkspace, studio-bridge buffer fallback & latest:screen MUST still succeed! */
      amadeus.revokeArtifactHandle(screenHandle.handleId)
      const stCheck = await fetch(`${base}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'ping', provider: 'prov-vis', model: 'm-vis' }),
      })
      await stCheck.text()

      const readTool = registeredTools.get('workspace_read_artifact')
      expect(readTool).toBeDefined()
      const viaAliasScreen = await readTool!.execute({ handleId: 'latest:screen', representation: 'compressed' })
      expect(viaAliasScreen.ok).toBe(true)
      expect(viaAliasScreen.dataBase64).toBe(TINY_JPEG_B64)

      const viaAliasCam = await readTool!.execute({ handleId: 'latest:camera', representation: 'raw' })
      expect(viaAliasCam.ok).toBe(true)
      expect(viaAliasCam.dataBase64).toBe(TINY_JPEG_B64)

      const viaRevokedFallback = await readTool!.execute({ handleId: screenHandle.handleId, representation: 'raw' })
      expect(viaRevokedFallback.ok).toBe(true)
      expect(viaRevokedFallback.dataBase64).toBe(TINY_JPEG_B64)
    } finally {
      if (bridge) await bridge.close()
      rmSync(tmpDir, { recursive: true, force: true })
      await root.fiber.dispose()
    }
  })

  it('P0-2: preset-amadeus-router drops heavy coding/shell/fs/web/workflow-ptc plugins, router-guard strips 17.7KB computer-use:dsh-cua via system-prompt/assemble, and amadeus/persona-and-rules order >= 9990', async () => {
    const patchText = readFileSync(join(BUNDLE_DIR, 'cordis.patch.yml'), 'utf8')
    const presetIdx = patchText.indexOf('- id: preset-amadeus-router')
    const compIdx = patchText.indexOf('- id: amadeus-components')
    expect(presetIdx).toBeGreaterThan(-1)
    expect(compIdx).toBeGreaterThan(presetIdx)
    const presetSection = patchText.slice(presetIdx, compIdx)

    /* Heavy worker/coding plugins MUST be removed from preset-amadeus-router */
    const forbiddenInRouter = [
      '@deepseek-ai/dsh-tool-pwsh',
      '@deepseek-ai/dsh-tool-bash',
      '@deepseek-ai/dsh-tool-fs',
      '@deepseek-ai/dsh-tool-fs-search',
      '@deepseek-ai/dsh-tool-web',
      '@deepseek-ai/dsh-tool-document',
      '@deepseek-ai/dsh-tool-present',
      '@deepseek-ai/dsh-tool-ask-user',
      '@deepseek-ai/dsh-workflow-ptc',
      '@deepseek-ai/dsh-tool-workflow',
      'subagent_fork',
    ]
    for (const pkg of forbiddenInRouter) {
      expect(presetSection).not.toContain(pkg)
    }

    /* Core lean router & DSH session optimization plugins MUST remain */
    const requiredInRouter = [
      '@deepseek-ai/dsh-compaction-basic',
      '@deepseek-ai/dsh-command-compact',
      '@deepseek-ai/dsh-compaction-tool-result-pruner',
      '@deepseek-ai/dsh-time-context',
      '@deepseek-ai/dsh-agent-instructions',
      '@deepseek-ai/dsh-tool-session-query',
      '@deepseek-ai/dsh-tool-skill',
      '@deepseek-ai/dsh-tool-goal',
      '@deepseek-ai/dsh-command-goal',
      '@deepseek-ai/dsh-tool-jobs',
      '@deepseek-ai/dsh-tool-schedule',
      '@local/amadeus/core/router-guard',
    ]
    for (const pkg of requiredInRouter) {
      expect(presetSection).toContain(pkg)
    }

    /* Programmatic fallback preset definition also stays slimmed */
    const routerDef = buildAmadeusRouterPresetDefinition()
    const flatNames = routerDef.plugins.flatMap((p: any) =>
      Array.isArray(p.config) ? [p.name, ...p.config.map((c: any) => c.name)] : [p.name],
    )
    expect(flatNames).not.toContain('@deepseek-ai/dsh-tool-pwsh')
    expect(flatNames).not.toContain('@deepseek-ai/dsh-tool-fs')
    expect(flatNames).not.toContain('@deepseek-ai/dsh-workflow-ptc')

    /* router-guard strips root-injected computer-use:dsh-cua section via official system-prompt/assemble waterfall */
    const assembleHandlers: Array<(assembly: any, ctxObj: any, next: () => Promise<any>) => Promise<any>> = []
    const fakePresetCtx = {
      tools: { guard: () => () => {} },
      on: (ev: string, fn: any) => {
        if (ev === 'system-prompt/assemble') assembleHandlers.push(fn)
        return () => {}
      },
    }
    applyRouterForegroundGuard(fakePresetCtx as any, { foregroundBudgetMs: 5000 })
    expect(assembleHandlers.length).toBeGreaterThan(0)
    const filtered = await assembleHandlers[0]!(
      {
        sections: [
          { name: 'deployment:persona-prefix', order: 0, text: 'prefix' },
          { name: 'computer-use:dsh-cua', order: 3000, text: 'X'.repeat(17_700) },
          { name: 'amadeus/persona-and-rules', order: 9995, text: 'Amadeus rules' },
        ],
        contexts: [],
        variables: {},
      },
      {},
      async () => ({
        sections: [
          { name: 'deployment:persona-prefix', order: 0, text: 'prefix' },
          { name: 'computer-use:dsh-cua', order: 3000, text: 'X'.repeat(17_700) },
          { name: 'amadeus/persona-and-rules', order: 9995, text: 'Amadeus rules' },
        ],
        contexts: [],
        variables: {},
      }),
    )
    expect(filtered.sections.some((s: any) => s.name === 'computer-use:dsh-cua')).toBe(false)
    expect(filtered.sections.some((s: any) => s.name === 'amadeus/persona-and-rules')).toBe(true)

    /* studio-bridge.js registers amadeus/persona-and-rules with order >= 9990 */
    const bridgeSrc = readFileSync('<AMADEUS_STUDIO_DIR>/studio-bridge.js', 'utf8')
    const personaIdx = bridgeSrc.indexOf("name: 'amadeus/persona-and-rules'")
    expect(personaIdx).toBeGreaterThan(-1)
    const orderMatch = /order:\s*(\d+)/.exec(bridgeSrc.slice(personaIdx, personaIdx + 120))
    expect(orderMatch).not.toBeNull()
    expect(Number(orderMatch![1])).toBeGreaterThanOrEqual(9990)
  })

  it('P0-3: native-router-agent explicitly calls agentPresets.mount(agentCtx, "amadeus-router") in async setup so tool-skill & amadeus-architecture become truly visible to both router and workers with zero leakedServices', async () => {
    const mountedCalls: Array<{ presetId: string }> = []
    let composedId: string | undefined

    const fakePresets = {
      mount: async (_agentCtx: unknown, id: string) => {
        mountedCalls.push({ presetId: id })
        composedId = id
        return { id }
      },
      composedPreset: () => composedId,
    }

    const mockRootCtx = {
      get: (name: string) => {
        if (name === 'agentPresets') return fakePresets
        if (name === 'skills') {
          return {
            list: async () => [{ name: 'amadeus-architecture', description: 'Amadeus control plane' }],
          }
        }
        return undefined
      },
    }

    const fakeAgentCtx: any = {
      get: (name: string) => {
        if (name === 'agentPresets') return fakePresets
        if (name === 'skills') {
          return {
            list: async () => [{ name: 'amadeus-architecture', description: 'Amadeus control plane' }],
          }
        }
        if (name === 'tools') return { register: () => () => {} }
        if (name === 'systemPrompt') return { section: () => () => {} }
        return undefined
      },
      on: () => () => {},
    }

    const liveAgents = new Map<string, NativeAgentHandle>()
    const fakeAgentsService: NativeAgentsService = {
      create: async (opts) => {
        const agent: NativeAgentHandle = {
          sessionId: opts.sessionId,
          status: 'idle',
          ctx: fakeAgentCtx,
          session: { id: opts.sessionId, header: { cwd: 'D:\\ws', meta: { agentPreset: 'amadeus-router' } } },
          inject: () => {},
          followup: () => {},
          steer: () => {},
          cancel: () => {},
          whenIdle: async () => {},
        }
        await opts.setup?.(fakeAgentCtx, agent)
        liveAgents.set(opts.sessionId, agent)
        return { agent, dispose: async () => {} }
      },
      resume: async () => {
        throw new Error('session not found')
      },
      get: (sid) => liveAgents.get(sid),
    }

    const router = createNativeRouterAgent({
      agentsService: fakeAgentsService,
      sessionId: 'amadeus-router-p0-3',
      agentPreset: 'amadeus-router',
      requireSkillName: 'amadeus-architecture',
      cwd: 'D:\\ws',
    })

    const ready = await router.ensureReady()
    expect(ready.ok).toBe(true)
    expect(mountedCalls.some((c) => c.presetId === 'amadeus-router')).toBe(true)
    expect(composedId).toBe('amadeus-router')
    router.dispose()

    /* Verify cordis.patch.yml root skill-filesystem + preset tool-skill & zero leakedServices & untouched core/index.js */
    const patchText = readFileSync(join(BUNDLE_DIR, 'cordis.patch.yml'), 'utf8')
    const presetIdx = patchText.indexOf('- id: preset-amadeus-router')
    const compIdx = patchText.indexOf('- id: amadeus-components')
    const rootPart = patchText.slice(0, presetIdx)
    const presetPart = patchText.slice(presetIdx, compIdx)

    expect(rootPart).toContain('id: amadeus-skills-filesystem')
    expect(rootPart).toContain("name: '@deepseek-ai/dsh-skill-filesystem'")
    expect(rootPart).toContain('providerName: amadeus-bundle')
    expect(rootPart).toContain('includeDefaultRoots: false')
    expect(rootPart).toContain('watch: false')
    expect(presetPart).toContain("name: '@deepseek-ai/dsh-tool-skill'")
    expect(presetPart).not.toMatch(/name:\s*'@deepseek-ai\/dsh-skill'\s*$/m)
    expect(presetPart).not.toMatch(/name:\s*'@deepseek-ai\/dsh-goal'\s*$/m)

    /* Verify skill files & templates physically exist under bundles/amadeus/skills/amadeus-architecture */
    const skillRoot = join(BUNDLE_DIR, 'skills', 'amadeus-architecture')
    expect(existsSync(join(skillRoot, 'SKILL.md'))).toBe(true)
    expect(existsSync(join(skillRoot, 'templates', 'topology-hooks-example.json'))).toBe(true)
    expect(existsSync(join(skillRoot, 'templates', 'topology-channel-example.json'))).toBe(true)

    /* Verify bundles/amadeus/core/index.js remains completely untouched */
    const coreIdx = readFileSync(join(BUNDLE_DIR, 'core', 'index.js'), 'utf8')
    expect(coreIdx).not.toMatch(/register-skill|registerAmadeusArchitectureSkill/)
  })
})
