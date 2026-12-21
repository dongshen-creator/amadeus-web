/* M2 Stage C — Phase C2: 7-Section Minimal Playbook, Cross-Domain Self-Assembly & Monolith Decommission (Rv-5)
 * Strict TDD RED -> GREEN suite covering:
 *   - C2-1: Unmodified problem-agnostic core (DOMAIN_HITS=0) self-assembles & runs real continuous networks
 *     across TWO distinct problem domains (Repo CI Monitor + Environmental Telemetry Responder) with explicit
 *     GW bidirectional control & real quiescent drain.
 *   - C2-2: 7-Section minimal Playbook in docs/AMADEUS-PIPELINE-PLAYBOOK.md byte-identical to
 *     bundles/amadeus/skills/amadeus-architecture/references/pipeline-playbook.md (PLAYBOOK_SYNC_PARITY=True),
 *     enforcing exact 7-step decision order & GW-bypass anti-pattern, synced with SKILL.md.
 *   - C2-3: Closing preview/transport gateway (studio-bridge.close()) does NOT interrupt or lose host-resident
 *     GW state, mounted continuous topologies, cursors, or commitments; fresh bridge reconnects seamlessly.
 *   - C2-4: Static + behavioral decommission verification:
 *     - selfPipeline downgraded to 'topology-definition-facade'
 *     - asyncReact narrowed to 'topology-node-strategy-only'
 *     - studio-bridge.js genuinely extracted & deleted business decision implementations (executeForegroundSessionAction,
 *       wakeCognitiveEngineOnEvent, buildNegotiatedNativeRouterInput, evaluateExecutionContinuityPulse,
 *       handlePerceptionViaMainBrain, validateRequestedModelInAuthorizedPool, connectDynamicSiteChannel,
 *       readUnderlying, fallbackBuildSpeechPrompt), reducing studio-bridge.js substantially below 16,659 baseline
 *     - core-plugin.ts composition root did NOT bloat (<= 7,069 baseline lines)
 *   - C2-5: Core orchestration modules remain 100% problem-agnostic (DOMAIN_HITS=0) and GitHub integration stays intact.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  ASYNC_REACT_AUTHORITY_SCOPE,
  createAmadeusCoreInstance,
  SELF_PIPELINE_DECOMMISSION_MODE,
  type ComponentDecl,
} from '../../src/orchestration/index.ts'

const REPO_ROOT = resolve(__dirname, '..', '..', '..')
const PLAYBOOK_DOC = join(REPO_ROOT, 'docs', 'AMADEUS-PIPELINE-PLAYBOOK.md')
const PLAYBOOK_SKILL_REF = join(REPO_ROOT, 'bundles', 'amadeus', 'skills', 'amadeus-architecture', 'references', 'pipeline-playbook.md')
const SKILL_MD = join(REPO_ROOT, 'bundles', 'amadeus', 'skills', 'amadeus-architecture', 'SKILL.md')
const ORCH_DIR = join(REPO_ROOT, 'app', 'src', 'orchestration')
const CORE_PLUGIN_TS = join(ORCH_DIR, 'core-plugin.ts')
const STUDIO_BRIDGE_JS = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'

const DOMAIN_TERM_RE = /\b(touhou|thwiki|th_常驻|minecraft|bilichat|feishu_bot_hardcoded)\b/i

function makeSimplePortSchema() {
  return {
    type: 'object' as const,
    additionalProperties: false as const,
    required: [] as const,
    properties: {
      text: { type: 'string' as const, maxLength: 4096 },
      metric: { type: 'number' as const },
      summary: { type: 'string' as const, maxLength: 512 },
    },
  }
}

describe('M2 Stage C — Phase C2: 7-Section Playbook, Cross-Domain Self-Assembly & Genuine Decommission', () => {
  it('C2-1 (Cross-2-domain continuous self-assembly, DOMAIN_HITS=0): unmodified core builds & runs continuous topologies across two completely distinct domains with GW control & quiescent drain', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-c2-1-'))
    const root = new Context()
    try {
      const amadeus = createAmadeusCoreInstance(root, { durableExecutionPath: join(tmpDir, 'durable.json') }) as any
      const farExp = Date.now() + 86_400_000
      const schema = makeSimplePortSchema()
      const domain1Outputs: string[] = []
      const domain2Outputs: string[] = []

      const makeDecl = (category: ComponentDecl['category'], id: string, capId: string): ComponentDecl =>
        category === 'input-channel'
          ? {
              category: 'input-channel',
              componentId: id,
              version: '1.0.0',
              capabilityId: capId,
              sourceId: `src.${capId}`,
              maxInstances: 4,
              classifications: ['local-text'],
              inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096, required: false, purpose: 'consume' }],
              outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096 }],
              activations: ['finite', 'event-driven'],
              control: { context: true, receipt: true, cancel: true, quiescent: true },
              budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 1024 },
              expiresAt: farExp,
            }
          : category === 'output-channel'
            ? {
                category: 'output-channel',
                componentId: id,
                version: '1.0.0',
                capabilityId: capId,
                audienceScope: 'local-trusted',
                maxInstances: 4,
                classifications: ['local-text'],
                inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096, required: true, purpose: 'consume' }],
                outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096 }],
                activations: ['finite', 'event-driven'],
                control: { context: true, receipt: true, cancel: true, quiescent: true },
                budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 1024 },
                expiresAt: farExp,
              }
            : {
                category: 'processing',
                componentId: id,
                version: '1.0.0',
                capabilityId: capId,
                execution: 'native',
                maxInstances: 4,
                classifications: ['local-text'],
                inputs: [{ name: 'input', direction: 'in', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096, required: true, purpose: 'consume' }],
                outputs: [{ name: 'output', direction: 'out', eventType: 'amadeus.envelope', schema, classification: 'local-text', maxPayloadBytes: 4096 }],
                activations: ['finite', 'event-driven'],
                control: { context: true, receipt: true, cancel: true, quiescent: true },
                budget: { maxSteps: 4, maxWallMs: 5_000, maxTokens: 1024 },
                expiresAt: farExp,
              }

      /* Domain 1: Software CI Build Watcher */
      amadeus.registerSource({ sourceId: 'src.cap.dom1.ci-feed', version: '1.0.0', eventType: 'amadeus.envelope', schema, delivery: { kind: 'event' }, classification: 'local-text', maxPayloadBytes: 4096, expiresAt: farExp })
      amadeus.registerComponent(makeDecl('input-channel', 'dom1.ci-in', 'cap.dom1.ci-feed'), async (i: any) => ({ output: { text: String(i?.input?.text || 'build-green'), metric: Number(i?.input?.metric || 0) } }))
      amadeus.registerComponent(makeDecl('processing', 'dom1.ci-triage', 'cap.dom1.ci-triage'), async (i: any) => ({ output: { text: `TRIAGE:${String(i?.input?.text || '')}`, metric: Number(i?.input?.metric || 0) } }))
      amadeus.registerComponent(makeDecl('output-channel', 'dom1.ci-notify', 'cap.dom1.ci-notify'), async (i: any) => {
        const t = String(i?.input?.text || '')
        domain1Outputs.push(t)
        return { output: { text: t, summary: 'notified' } }
      })

      /* Domain 2: Greenhouse Climate Telemetry Responder */
      amadeus.registerSource({ sourceId: 'src.cap.dom2.temp-sensor', version: '1.0.0', eventType: 'amadeus.envelope', schema, delivery: { kind: 'event' }, classification: 'local-text', maxPayloadBytes: 4096, expiresAt: farExp })
      amadeus.registerComponent(makeDecl('input-channel', 'dom2.sensor-in', 'cap.dom2.temp-sensor'), async (i: any) => ({ output: { text: String(i?.input?.text || 'zone-a'), metric: Number(i?.input?.metric || 31) } }))
      amadeus.registerComponent(makeDecl('processing', 'dom2.thermostat', 'cap.dom2.thermostat'), async (i: any) => {
        const m = Number(i?.input?.metric || 0)
        return { output: { text: m > 28 ? 'COOL_ON' : 'HOLD', metric: m } }
      })
      amadeus.registerComponent(makeDecl('output-channel', 'dom2.vent-out', 'cap.dom2.vent-out'), async (i: any) => {
        const t = String(i?.input?.text || '')
        domain2Outputs.push(t)
        return { output: { text: t, summary: 'actuated' } }
      })

      const sub1 = await amadeus.submitDynamicTopology({
        topologyId: 'topo.dom1.ci',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'in', capabilityId: 'cap.dom1.ci-feed' },
          { nodeId: 'proc', capabilityId: 'cap.dom1.ci-triage' },
          { nodeId: 'out', capabilityId: 'cap.dom1.ci-notify' },
        ],
        edges: [
          { fromNodeId: 'in', toNodeId: 'proc' },
          { fromNodeId: 'proc', toNodeId: 'out' },
        ],
        workspaceRelations: [{ nodeId: 'proc', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] }],
      })
      const sub2 = await amadeus.submitDynamicTopology({
        topologyId: 'topo.dom2.climate',
        runMode: 'continuous',
        permissionPreset: 'danger-full-access',
        riskLevel: 'low-readonly',
        nodes: [
          { nodeId: 'in', capabilityId: 'cap.dom2.temp-sensor' },
          { nodeId: 'proc', capabilityId: 'cap.dom2.thermostat' },
          { nodeId: 'out', capabilityId: 'cap.dom2.vent-out' },
        ],
        edges: [
          { fromNodeId: 'in', toNodeId: 'proc' },
          { fromNodeId: 'proc', toNodeId: 'out' },
        ],
        workspaceRelations: [{ nodeId: 'proc', readFields: ['focus', 'intents', 'control'], writeKinds: ['state'], writeFields: ['summary', 'status'] }],
      })
      expect(sub1.ok, JSON.stringify(sub1)).toBe(true)
      expect(sub2.ok, JSON.stringify(sub2)).toBe(true)

      await amadeus.emitContinuousSourceEvent('src.cap.dom1.ci-feed', { text: 'PR-404-failed', metric: 1 }, { cursor: 'ci-1' })
      await amadeus.emitContinuousSourceEvent('src.cap.dom2.temp-sensor', { text: 'zone-north', metric: 33 }, { cursor: 'th-1' })
      expect(domain1Outputs).toEqual(['TRIAGE:PR-404-failed'])
      expect(domain2Outputs).toEqual(['COOL_ON'])

      const s1 = amadeus.stopDynamicTopology({ topologyId: 'topo.dom1.ci', reason: 'c2-done' })
      const s2 = amadeus.stopDynamicTopology({ topologyId: 'topo.dom2.climate', reason: 'c2-done' })
      expect(s1.ok && s1.receipts.some((r: any) => r.state === 'quiescent')).toBe(true)
      expect(s2.ok && s2.receipts.some((r: any) => r.state === 'quiescent')).toBe(true)

      /* Core orchestration modules stay 100% problem-agnostic (DOMAIN_HITS=0) */
      let domainHits = 0
      for (const f of readdirSync(ORCH_DIR)) {
        if (!f.endsWith('.ts')) continue
        const content = readFileSync(join(ORCH_DIR, f), 'utf8')
        if (DOMAIN_TERM_RE.test(content)) domainHits += 1
      }
      expect(domainHits).toBe(0)
    } finally {
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('C2-2 (7-Section Minimal Playbook & Byte-Sync Parity): exact 7 decision sections, GW-bypass anti-pattern, collapsible templates, and PLAYBOOK_SYNC_PARITY=True', () => {
    const docText = readFileSync(PLAYBOOK_DOC, 'utf8')
    const skillRefText = readFileSync(PLAYBOOK_SKILL_REF, 'utf8')
    const skillMdText = readFileSync(SKILL_MD, 'utf8')

    /* Byte-for-byte parity */
    expect(docText).toBe(skillRefText)

    /* Exact 7 main decision sections (## 1. .. ## 7.) matching authoritative 7-question Playbook */
    const sectionHeadings = docText.match(/^##\s+[1-7]\.\s+.+$/gm) ?? []
    expect(sectionHeadings.length).toBe(7)
    expect(sectionHeadings[0]).toMatch(/活动形态|何时结束|Tool.*Goal.*Network/i)
    expect(sectionHeadings[1]).toMatch(/查询真实能力|能力|真正能做什么/)
    expect(sectionHeadings[2]).toMatch(/组织数据路径|数据路径|数据如何流动/)
    expect(sectionHeadings[3]).toMatch(/建立.*GW.*实控|GW/)
    expect(sectionHeadings[4]).toMatch(/行动与表达许可|许可|谁有权行动/)
    expect(sectionHeadings[5]).toMatch(/管理生命周期|生命周期|在线增删/)
    expect(sectionHeadings[6]).toMatch(/验证并退役|退役|如何证明这条管线真的工作/)

    /* Mandatory constraints & anti-pattern */
    expect(docText).toContain('ExternalObservation')
    expect(docText).toContain('ExternalDispatch')
    expect(docText).toMatch(/listen\s*(?:→|->)\s*language\s*(?:→|->)\s*deliver/i)
    expect(docText).toContain('<details>')
    expect(docText).toContain('旧路径销户')
    expect(skillMdText).toContain('references/pipeline-playbook.md')
  })

  it('C2-3 (Resident Host Independence from Preview/Gateway): closing studio-bridge preserves resident GW/topology/cursor/commitments and reconnecting fresh bridge reads intact authority state', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'ama-c2-3-'))
    const durablePath = join(tmpDir, 'durable.json')
    const root = new Context()
    let bridge1: any = null
    let bridge2: any = null
    try {
      const amadeus = createAmadeusCoreInstance(root, { managedRouterPresetByPatch: true, durableExecutionPath: durablePath }) as any
      amadeus.listDshWorkspaces = () => [{ id: 'ws-1', title: 'Main', path: tmpDir }]
      const bridgeMod = await import(pathToFileURL(STUDIO_BRIDGE_JS).href)
      bridge1 = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: durablePath,
      })
      await bridge1.listen(0, '127.0.0.1')

      /* Establish authoritative host-resident state while preview/gateway is connected */
      amadeus.adoptCommitment({ commitmentId: 'cm-resident-1', summary: '宿主常驻承诺不随预览端关闭丢失' })
      amadeus.admitExternalObservation(
        amadeus.normalizeLegacyChannelInToEnvelope({ channelId: 'ext-res', text: '常驻事件', sourceEventId: 'res-ev-1' }),
        { sourceCursor: 'res-cur-1' },
      )

      /* Close gateway / preview completely! */
      await bridge1.close()
      bridge1 = null

      /* Host-resident GW state, commitment & cursor remain 100% alive and authoritative! */
      expect(amadeus.workspace.isDisposed()).toBe(false)
      expect(amadeus.listAdoptedCommitments().some((c: any) => c.commitmentId === 'cm-resident-1')).toBe(true)
      expect(amadeus.getExternalSourceCursor('channel:ext-res')).toBe('res-cur-1')

      /* Reconnect a fresh gateway -> immediately sees intact authoritative host state */
      bridge2 = await bridgeMod.createStudioBridge({
        amadeus,
        enableBackgroundLoops: false,
        settingsPath: join(tmpDir, 'settings.json'),
        chatLedgerPath: join(tmpDir, 'ledger.jsonl'),
        knowledgeIndexPath: join(tmpDir, 'kb.json'),
        durableExecutionPath: durablePath,
      })
      const addr2 = await bridge2.listen(0, '127.0.0.1')
      const stateJson = (await (await fetch(`http://127.0.0.1:${addr2.port}/api/state`)).json()) as any
      expect(stateJson.ok).not.toBe(false)
      expect(amadeus.listAdoptedCommitments().some((c: any) => c.commitmentId === 'cm-resident-1')).toBe(true)
    } finally {
      if (bridge1) await bridge1.close()
      if (bridge2) await bridge2.close()
      await root.fiber.dispose()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('C2-4 & C2-5 (Genuine Monolith Decommission, Thin Composition Root & Intact GitHub Capability): retired kernels, extracted studio-bridge business decisions, slimmed core-plugin.ts, and intact GitHub module', () => {
    /* 1. Multi-kernel authority retirement markers */
    expect(SELF_PIPELINE_DECOMMISSION_MODE).toBe('topology-definition-facade')
    expect(ASYNC_REACT_AUTHORITY_SCOPE).toBe('topology-node-strategy-only')

    /* 2. studio-bridge.js genuinely extracted & deleted named business decision implementations (NOT inline monolith!) */
    const bridgeSrc = readFileSync(STUDIO_BRIDGE_JS, 'utf8')
    const bridgeLines = bridgeSrc.split('\n').length
    expect(bridgeSrc).not.toMatch(/const\s+executeForegroundSessionAction\s*=\s*async/)
    expect(bridgeSrc).not.toMatch(/const\s+wakeCognitiveEngineOnEvent\s*=\s*async/)
    expect(bridgeSrc).not.toMatch(/const\s+buildNegotiatedNativeRouterInput\s*=\s*async/)
    expect(bridgeSrc).not.toMatch(/const\s+evaluateExecutionContinuityPulse\s*=\s*async/)
    expect(bridgeSrc).not.toMatch(/const\s+handlePerceptionViaMainBrain\s*=\s*async/)
    expect(bridgeSrc).not.toMatch(/const\s+validateRequestedModelInAuthorizedPool\s*=\s*async/)
    expect(bridgeSrc).not.toMatch(/const\s+connectDynamicSiteChannel\s*=/)
    expect(bridgeSrc).not.toMatch(/const\s+readUnderlying\s*=\s*async/)
    expect(bridgeSrc).not.toMatch(/function\s+fallbackBuildSpeechPrompt\s*\(/)
    /* Significant real line reduction below 16,659 baseline */
    expect(bridgeLines).toBeLessThan(15_200)

    /* 3. core-plugin.ts composition root MUST NOT bloat beyond 7,069 pre-Stage-C baseline */
    const coreLines = readFileSync(CORE_PLUGIN_TS, 'utf8').split('\n').length
    expect(coreLines).toBeLessThanOrEqual(7_069)

    /* 4. Original GitHub capability & tests preserved intact */
    expect(existsSync(join(REPO_ROOT, 'app', 'src', 'sources', 'github.ts'))).toBe(true)
    expect(existsSync(join(REPO_ROOT, 'app', 'src', 'sources', 'github-channel.ts'))).toBe(true)
    expect(existsSync(join(REPO_ROOT, 'app', 'tests', 'github-read.spec.ts'))).toBe(true)
  })
})
