import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createGlobalWorkspace } from '../../src/orchestration/workspace.ts'
import { createThreadSubscriptionEngine } from '../../src/orchestration/thread-subscriptions.ts'
import {
  ENVELOPE_PROTOCOL_VERSION,
  createTemporalFoldedPacket,
  type MessageEnvelope,
  type ProvenanceKind,
} from '../../src/orchestration/envelope.ts'
import { createAmadeusCoreInstance } from '../../src/orchestration/core-plugin.ts'
import {
  createBehavioralContextEngine,
  type BehavioralContextRole,
} from '../../src/orchestration/behavioral-context.ts'

function makeEnv<T>(opts: {
  messageId: string
  correlationId: string
  causationId?: string | null
  participantId: string
  kind: MessageEnvelope['kind']
  provenanceKind: ProvenanceKind
  originId: string
  nowMs: number
  payload: T
  frameRevision?: number
  generation?: number
}): MessageEnvelope<T> {
  return {
    protocolVersion: ENVELOPE_PROTOCOL_VERSION,
    messageId: opts.messageId,
    correlationId: opts.correlationId,
    causationId: opts.causationId ?? null,
    participantId: opts.participantId,
    principalId: 'owner',
    sessionId: null,
    personaId: 'amadeus',
    generation: opts.generation ?? 0,
    taskId: null,
    taskRevision: null,
    frameRevision: opts.frameRevision ?? 0,
    occurredAt: opts.nowMs,
    recordedAt: opts.nowMs,
    expiresAt: opts.nowMs + 60_000,
    classification: 'general',
    provenance: {
      kind: opts.provenanceKind,
      originId: opts.originId,
      evidenceIds: [],
      summary: opts.messageId,
    },
    kind: opts.kind,
    payload: opts.payload,
  }
}

function makeMockCordisCtx() {
  return {
    get: () => undefined,
    on: () => () => {},
    effect: () => () => {},
    inject: () => {},
  } as never
}

describe('Spec 026 · G5: Behavioral Context Derived View, Physical 6-Typing, Inline & Spill, and Chained Recall (V6)', () => {
  it('G5-01: Derived view across 4 roles (gw, router, language, pipeline-llm), physical 6-typing, strict internal-control non-leak, and audience isolation', async () => {
    const now = 1_765_000_000_000
    const workspace = createGlobalWorkspace({ principalId: 'owner', personaId: 'amadeus', nowMs: now })
    const threads = createThreadSubscriptionEngine({ principalId: 'owner', now: () => now })

    try {
      workspace.registerParticipant({
        participantId: 'local-ui',
        principalId: 'owner',
        supportedOps: ['context'],
        allowedClassifications: ['general'],
        audienceScopes: ['local-foreground-user'],
        maxPending: 16,
        maxPayloadBytes: 16384,
      })
      workspace.registerParticipant({
        participantId: 'worker-sess-42',
        principalId: 'owner',
        supportedOps: ['context'],
        allowedClassifications: ['general'],
        audienceScopes: ['local-foreground-user'],
        maxPending: 16,
        maxPayloadBytes: 16384,
      })

      /* Adopt a real commitment, activity, intent revision, negative outcome, causal link, and SpeechIntent */
      const c1 = workspace.adoptCommitment({
        commitmentId: 'commit-build-1',
        summary: 'Compile audio pipeline and run latency checks',
        evidenceIds: ['ev-build-log-1'],
        boundSessionId: 'worker-sess-42',
        grantRef: { grantId: 'grant-build-1', scope: ['build', 'test'], grantedSessionId: 'worker-sess-42', revision: 1 },
        correlationId: 'corr-build-1',
        nowMs: now,
      })
      expect(c1.ok).toBe(true)

      const i1 = workspace.submitIntent(
        makeEnv({
          messageId: 'msg-intent-1',
          correlationId: 'corr-build-1',
          participantId: 'local-ui',
          kind: 'context',
          provenanceKind: 'user',
          originId: 'local-ui',
          nowMs: now,
          payload: { intentId: 'intent-build', goal: 'Compile audio pipeline (v1)', constraints: {}, revision: 1 },
        }),
        now,
      )
      expect(i1.ok).toBe(true)

      const i2 = workspace.submitIntent(
        makeEnv({
          messageId: 'msg-intent-2',
          correlationId: 'corr-build-1',
          causationId: 'msg-intent-1',
          participantId: 'local-ui',
          kind: 'context',
          provenanceKind: 'user',
          originId: 'local-ui',
          nowMs: now + 100,
          payload: { intentId: 'intent-build', goal: 'Compile audio pipeline and check p95 latency (v2)', constraints: {}, revision: 2 },
        }),
        now + 100,
      )
      expect(i2.ok).toBe(true)

      const a1 = workspace.submitActivity(
        makeEnv({
          messageId: 'msg-act-1',
          correlationId: 'corr-build-1',
          causationId: 'msg-intent-2',
          participantId: 'worker-sess-42',
          kind: 'progress',
          provenanceKind: 'tool',
          originId: 'worker-sess-42',
          nowMs: now + 200,
          payload: {
            activityId: 'act-build-1',
            status: 'running',
            summary: 'Running latency benchmark stage 2/3 on worker-sess-42',
            taskRevision: 2,
          },
        }),
        now + 200,
      )
      expect(a1.ok).toBe(true)

      /* Submit negative outcome / failed step so behavioral context preserves negation & failure honestly */
      const aFail = workspace.submitActivity(
        makeEnv({
          messageId: 'msg-act-fail',
          correlationId: 'corr-build-1',
          causationId: 'msg-act-1',
          participantId: 'worker-sess-42',
          kind: 'failure',
          provenanceKind: 'tool',
          originId: 'worker-sess-42',
          nowMs: now + 250,
          payload: {
            activityId: 'act-gpu-probe',
            status: 'failed',
            summary: 'GPU probe failed: driver timeout (not retried)',
            taskRevision: 1,
          },
        }),
        now + 250,
      )
      expect(aFail.ok).toBe(true)

      /* Submit external observation packet */
      const pktRes = workspace.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-obs-1',
          tier: 'component-gw',
          nodeId: 'sensor-thermal',
          stage: 'observed',
          summary: 'CPU temperature reached 74C during benchmark',
          observedAt: now + 300,
          deltaMs: 300,
          expiresAt: now + 60_000,
          provenance: 'fact',
          generation: 0,
          correlationId: 'corr-build-1',
        }),
        { bucketKey: 'sensor:thermal', nowMs: now + 300 },
      )
      expect(pktRes.ok).toBe(true)

      /* Issue real SpeechIntent & record expression dispatch lifecycle */
      const si = workspace.issueSpeechIntent({
        audience: 'local-foreground-user',
        purpose: 'result',
        evidenceIds: ['ev-build-log-1'],
        commitmentIds: ['commit-build-1'],
        allowedClaimScope: 'verified-status',
        correlationId: 'corr-build-1',
        causationId: 'msg-act-1',
        nowMs: now + 400,
      })
      expect(si.ok).toBe(true)
      if (!si.ok) throw new Error('speech intent failed')

      workspace.recordDispatchLifecycle({
        stage: 'dispatch-confirmed',
        messageId: 'msg-expr-1',
        causationId: si.value.intentId,
        correlationId: 'corr-build-1',
        targetSurface: 'local-foreground-user',
        detail: 'Latency benchmark is at stage 2 of 3; GPU probe timed out.',
        timestampMs: now + 420,
      })

      /* Bind thread & subscription */
      const th = threads.ensureThread({ sourceId: 'local-ci', externalThreadKey: 'build-42', title: 'Audio Build #42', nowMs: now })
      threads.subscribe({
        threadId: th.threadId,
        workerId: 'worker-sess-42',
        commitmentId: 'commit-build-1',
        mode: 'action',
        allowedScope: { actions: ['build', 'test'], sourceIds: ['local-ci'] },
        grantRevision: 1,
        nowMs: now,
      })

      const engine = createBehavioralContextEngine({
        workspace,
        threadSubscriptions: threads,
        readDialogueEntries: () => [
          {
            entryId: 'dlg-human-1',
            physicalType: 'human-utterance',
            actor: 'principal:owner',
            audience: 'local-foreground-user',
            text: 'Run the audio latency benchmark and tell me if anything fails.',
            observedAt: now - 50,
            messageId: 'msg-human-1',
            correlationId: 'corr-build-1',
            trustDomain: 'local-trusted',
          },
          {
            entryId: 'dlg-internal-1',
            physicalType: 'internal-control',
            actor: 'gw:watch-controller',
            audience: 'local-foreground-user',
            text: '[INTERNAL WATCH DIRECTIVE] Poll build status every tick and watch thermal sensor.',
            observedAt: now + 150,
            messageId: 'msg-internal-1',
            correlationId: 'corr-build-1',
            trustDomain: 'local-trusted',
          },
          {
            entryId: 'dlg-expr-private-1',
            physicalType: 'self-expression',
            actor: 'amadeus:language',
            audience: 'local-foreground-user',
            text: 'Latency benchmark is at stage 2 of 3; GPU probe timed out.',
            observedAt: now + 420,
            messageId: 'msg-expr-1',
            causationId: si.value.intentId,
            correlationId: 'corr-build-1',
            trustDomain: 'local-trusted',
          },
          {
            entryId: 'dlg-expr-ext-1',
            physicalType: 'self-expression',
            actor: 'amadeus:language',
            audience: 'im-public-room',
            text: 'Public room status update only.',
            observedAt: now + 430,
            messageId: 'msg-expr-ext-1',
            correlationId: 'corr-public-1',
            trustDomain: 'external-untrusted',
          },
        ],
      })

      /* 1. Language role projection for local-foreground-user: sees human utterance, verified actions, negative outcome, own expression to THIS audience — NEVER internal-control, NEVER other audience! */
      const langView = await engine.buildBehavioralContext({
        role: 'language',
        audience: 'local-foreground-user',
        callerTrustDomain: 'local-trusted',
        nowMs: now + 500,
      })
      expect(langView.derivedFromFrameRevision).toBe(workspace.snapshot().frameRevision)
      expect(langView.activeWork.some((w) => w.activityId === 'act-build-1')).toBe(true)
      expect(langView.negativeOutcomes.some((n) => n.summary.includes('GPU probe failed'))).toBe(true)
      expect(langView.inlinedItems.some((it) => it.physicalType === 'internal-control')).toBe(false)
      expect(langView.renderedSummary).not.toContain('INTERNAL WATCH DIRECTIVE')
      expect(langView.recentExpressionsToAudience.some((e) => e.messageId === 'msg-expr-1')).toBe(true)
      expect(langView.recentExpressionsToAudience.some((e) => e.messageId === 'msg-expr-ext-1')).toBe(false)

      /* 2. External untrusted language caller NEVER sees local-trusted private work/dialogue */
      const extLangView = await engine.buildBehavioralContext({
        role: 'language',
        audience: 'im-public-room',
        callerTrustDomain: 'external-untrusted',
        nowMs: now + 500,
      })
      expect(extLangView.renderedSummary).not.toContain('INTERNAL WATCH DIRECTIVE')
      expect(extLangView.renderedSummary).not.toContain('GPU probe failed')
      expect(extLangView.recentExpressionsToAudience.every((e) => e.audience === 'im-public-room')).toBe(true)

      /* 3. Router role sees execution grounds, grant scopes, thread subscriptions, and internal-control clearly typed (NEVER as human-utterance) */
      const routerView = await engine.buildBehavioralContext({
        role: 'router',
        callerTrustDomain: 'local-trusted',
        nowMs: now + 500,
      })
      expect(routerView.activeWork.some((w) => w.commitmentId === 'commit-build-1' && w.grantScope.includes('build'))).toBe(true)
      expect(routerView.roleSpecific.router?.activeSubscriptionsCount).toBeGreaterThanOrEqual(1)
      const internalItem = routerView.inlinedItems.find((it) => it.entryId === 'dlg-internal-1')
      expect(internalItem?.physicalType).toBe('internal-control')

      /* 4. GW role sees commitments, intent revisions (v1 -> v2), conflicts, spotlight */
      const gwView = await engine.buildBehavioralContext({
        role: 'gw',
        callerTrustDomain: 'local-trusted',
        nowMs: now + 500,
      })
      expect(gwView.intentRevisions.some((i) => i.revision === 2 && i.goal.includes('v2'))).toBe(true)
      expect(gwView.roleSpecific.gw?.commitmentsCount).toBe(1)

      /* 5. Pipeline-LLM role sees focused local purpose & constraints when GW focuses spotlight */
      workspace.focusSpotlight({
        targetId: 'act-build-1',
        targetKind: 'session',
        sessionId: 'worker-sess-42',
        label: 'Audio Benchmark Worker',
        salienceScore: 0.9,
        reason: 'active-benchmark',
        nowMs: now + 510,
      })
      const pipeView = await engine.buildBehavioralContext({
        role: 'pipeline-llm',
        focusActivityId: 'act-build-1',
        callerTrustDomain: 'local-trusted',
        nowMs: now + 520,
      })
      expect(pipeView.roleSpecific.pipelineLlm?.focusActivityId).toBe('act-build-1')
      expect(pipeView.roleSpecific.pipelineLlm?.localPurpose).toContain('stage 2/3')

      /* All 4 role strings strictly supported */
      const roles: BehavioralContextRole[] = ['gw', 'router', 'language', 'pipeline-llm']
      expect(roles).toHaveLength(4)
    } finally {
      workspace.dispose()
    }
  })

  it('G5-02: Inline & Spill (V6) compresses by semantic units within budget with on-demand expandSpilledRef (never blind mid-fact truncation)', async () => {
    const now = 1_765_000_100_000
    const workspace = createGlobalWorkspace({ principalId: 'owner', personaId: 'amadeus', nowMs: now })
    try {
      for (let i = 1; i <= 12; i += 1) {
        workspace.submitTemporalPacket(
          createTemporalFoldedPacket({
            messageId: `pkt-unit-${i}`,
            tier: 'component-gw',
            nodeId: `sensor-${i}`,
            stage: 'observed',
            summary: `SEMANTIC_UNIT_${i}: Verified calibration batch #${i} completed with drift=0.0${i}ms across channel alpha.`,
            observedAt: now + i * 100,
            deltaMs: 100,
            expiresAt: now + 120_000,
            provenance: 'fact',
            generation: 0,
            correlationId: `corr-unit-${i}`,
          }),
          { bucketKey: `sensor:batch-${i % 3}`, nowMs: now + i * 100 },
        )
      }

      const engine = createBehavioralContextEngine({ workspace })
      const tight = await engine.buildBehavioralContext({
        role: 'router',
        callerTrustDomain: 'local-trusted',
        maxBytes: 1200,
        nowMs: now + 2000,
      })

      expect(tight.inlinedItems.length).toBeGreaterThan(0)
      expect(tight.spilledRefs.length).toBeGreaterThan(0)
      /* Every inlined semantic unit is intact (never mid-fact chopped!) */
      for (const item of tight.inlinedItems) {
        if (item.summary.includes('SEMANTIC_UNIT_')) {
          expect(item.summary).toContain('across channel alpha.')
        }
      }
      /* Expanding a spilled ref returns the complete unchopped semantic unit! */
      const firstSpill = tight.spilledRefs[0]!
      const expanded = await engine.expandSpilledRef(firstSpill.refId, { callerTrustDomain: 'local-trusted' })
      expect(expanded.ok).toBe(true)
      expect(expanded.item?.summary).toContain('across channel alpha.')

      /* External untrusted caller CANNOT expand a local-trusted spilled ref! */
      const blockedExpand = await engine.expandSpilledRef(firstSpill.refId, { callerTrustDomain: 'external-untrusted' })
      expect(blockedExpand.ok).toBe(false)
      expect(blockedExpand.code).toBe('trust-domain-forbidden')
    } finally {
      workspace.dispose()
    }
  })

  it('G5-03: Chained Recall (V6) traverses unique-ID reference graph hop-by-hop and recovers exited Worker activity facts', async () => {
    const now = 1_765_000_200_000
    const workspace = createGlobalWorkspace({ principalId: 'owner', personaId: 'amadeus', nowMs: now })
    const threads = createThreadSubscriptionEngine({ principalId: 'owner', now: () => now })
    try {
      const th = threads.ensureThread({ sourceId: 'source-ci', externalThreadKey: 'job-99', title: 'Nightly Regression #99', nowMs: now })
      workspace.adoptCommitment({
        commitmentId: 'commit-nightly-99',
        summary: 'Investigate flaky parser test in job-99',
        evidenceIds: ['ev-stacktrace-99'],
        boundSessionId: 'worker-exited-99',
        correlationId: 'corr-nightly-99',
        nowMs: now,
      })

      const engine = createBehavioralContextEngine({ workspace, threadSubscriptions: threads })
      engine.indexReferenceNode({
        refId: 'trigger:trig-99',
        kind: 'trigger',
        summary: 'CI webhook reported flaky parser test in job-99',
        trustDomain: 'local-trusted',
        observedAt: now,
        links: [{ targetRefId: `thread:${th.threadId}`, relation: 'arrived-on-thread' }],
      })
      engine.indexReferenceNode({
        refId: `thread:${th.threadId}`,
        kind: 'thread',
        summary: 'Thread Nightly Regression #99',
        trustDomain: 'local-trusted',
        observedAt: now + 10,
        links: [{ targetRefId: 'commitment:commit-nightly-99', relation: 'adopted-commitment' }],
      })
      engine.indexReferenceNode({
        refId: 'commitment:commit-nightly-99',
        kind: 'commitment',
        summary: 'Investigate flaky parser test in job-99',
        trustDomain: 'local-trusted',
        observedAt: now + 20,
        links: [
          { targetRefId: 'session:worker-exited-99', relation: 'executed-by-session' },
          { targetRefId: 'evidence:ev-stacktrace-99', relation: 'grounded-by-evidence' },
        ],
      })
      engine.indexReferenceNode({
        refId: 'session:worker-exited-99',
        kind: 'session',
        summary: 'Worker worker-exited-99 finished root-cause analysis: race condition in UTF-8 decoder flush',
        status: 'exited',
        trustDomain: 'local-trusted',
        observedAt: now + 30,
        links: [
          { targetRefId: 'activity:act-rca-99', relation: 'ran-activity' },
          { targetRefId: 'evidence:ev-stacktrace-99', relation: 'produced-evidence' },
        ],
      })
      engine.indexReferenceNode({
        refId: 'activity:act-rca-99',
        kind: 'activity',
        summary: 'Patched decoder flush race and verified 50/50 green runs',
        status: 'completed',
        trustDomain: 'local-trusted',
        observedAt: now + 40,
        links: [{ targetRefId: 'evidence:ev-stacktrace-99', relation: 'verified-with' }],
      })
      engine.indexReferenceNode({
        refId: 'evidence:ev-stacktrace-99',
        kind: 'evidence',
        summary: 'Decoder flush stacktrace + 50/50 green soak proof',
        trustDomain: 'local-trusted',
        observedAt: now + 45,
        links: [],
      })

      /* Simulate Worker Session exiting and being revoked from commitment */
      workspace.revokeCommitmentSession('commit-nightly-99', 'worker-exited-99', 'worker-exited-after-completion', now + 50)
      workspace.recordCommitmentReceipt({
        commitmentId: 'commit-nightly-99',
        status: 'completed',
        receiptId: 'rcpt-99',
        evidenceIds: ['ev-stacktrace-99'],
        correlationId: 'corr-nightly-99',
        nowMs: now + 55,
      })

      const hop1 = engine.expandReferenceHop('trigger:trig-99', { callerTrustDomain: 'local-trusted' })
      expect(hop1.ok).toBe(true)
      expect(hop1.node?.refId).toBe('trigger:trig-99')
      expect(hop1.nextHops.some((h) => h.refId === `thread:${th.threadId}` && h.relation === 'arrived-on-thread')).toBe(true)

      const chain = engine.chainedRecall({
        startRefId: 'trigger:trig-99',
        maxHops: 4,
        callerTrustDomain: 'local-trusted',
      })
      expect(chain.ok).toBe(true)
      expect(chain.visitedNodes.some((n) => n.refId === 'session:worker-exited-99' && n.summary.includes('UTF-8 decoder flush'))).toBe(true)
      expect(chain.visitedNodes.some((n) => n.refId === 'activity:act-rca-99' && n.summary.includes('50/50 green'))).toBe(true)
      expect(chain.visitedNodes.some((n) => n.refId === 'evidence:ev-stacktrace-99')).toBe(true)

      const deniedChain = engine.chainedRecall({
        startRefId: 'trigger:trig-99',
        maxHops: 3,
        callerTrustDomain: 'external-untrusted',
      })
      expect(deniedChain.ok).toBe(false)
      expect(deniedChain.code).toBe('trust-domain-forbidden')
    } finally {
      workspace.dispose()
    }
  })

  it('G5-04: Live Understanding Probes ("现在在做什么 / 刚才为什么这么说 / 那句话是谁说的 / 进度如何"), zero polling, zero fabrication, and deep-retrieval fallback', async () => {
    const now = Date.now()
    const tmp = mkdtempSync(join(tmpdir(), 'ama-g5-probe-'))
    const core = createAmadeusCoreInstance(makeMockCordisCtx(), {
      principalId: 'owner',
      personaId: 'amadeus',
      memoryDbPath: join(tmp, 'mem.sqlite'),
      memoryAssetDir: join(tmp, 'assets'),
    })
    try {
      const ws = core.workspace
      ws.registerParticipant({
        participantId: 'worker-media-7',
        principalId: 'owner',
        supportedOps: ['context'],
        allowedClassifications: ['general'],
        audienceScopes: ['local-foreground-user'],
        maxPending: 16,
        maxPayloadBytes: 16384,
      })
      ws.adoptCommitment({
        commitmentId: 'commit-probe-1',
        summary: 'Verify media transcoding checksums',
        boundSessionId: 'worker-media-7',
        evidenceIds: ['ev-checksum-7'],
        correlationId: 'corr-probe-1',
        nowMs: now,
      })
      const aRes = ws.submitActivity(
        makeEnv({
          messageId: 'msg-act-media-7',
          correlationId: 'corr-probe-1',
          participantId: 'worker-media-7',
          kind: 'progress',
          provenanceKind: 'tool',
          originId: 'worker-media-7',
          nowMs: now + 10,
          generation: ws.snapshot().generation,
          payload: {
            activityId: 'act-media-7',
            status: 'running',
            summary: 'Transcoding verification at 68% (17/25 clips checked)',
            taskRevision: 1,
          },
        }),
        now + 10,
      )
      expect(aRes.ok).toBe(true)

      const si = ws.issueSpeechIntent({
        audience: 'local-foreground-user',
        purpose: 'result',
        evidenceIds: ['ev-checksum-7'],
        commitmentIds: ['commit-probe-1'],
        allowedClaimScope: 'verified-status',
        correlationId: 'corr-probe-1',
        causationId: 'msg-act-media-7',
        nowMs: now + 20,
      })
      expect(si.ok).toBe(true)
      if (!si.ok) throw new Error('issueSpeechIntent failed')
      ws.recordDispatchLifecycle({
        stage: 'dispatch-confirmed',
        messageId: 'msg-spoken-7',
        causationId: si.value.intentId,
        correlationId: 'corr-probe-1',
        targetSurface: 'local-foreground-user',
        detail: '已核对 17 个片段，目前进度 68%。',
        timestampMs: now + 30,
      })

      const bc = createBehavioralContextEngine({
        workspace: ws,
        threadSubscriptions: core.threadSubscriptions,
        readDialogueEntries: () => [
          {
            entryId: 'd-u1',
            physicalType: 'human-utterance',
            actor: 'principal:owner',
            audience: 'local-foreground-user',
            text: 'Check all 25 media clips.',
            observedAt: now - 10,
            messageId: 'msg-u1',
            correlationId: 'corr-probe-1',
            trustDomain: 'local-trusted',
          },
          {
            entryId: 'd-ctrl1',
            physicalType: 'internal-control',
            actor: 'gw:internal-watchdog',
            audience: 'local-foreground-user',
            text: 'INTERNAL_WATCH_CONTROL_DO_NOT_SHOW',
            observedAt: now + 15,
            messageId: 'msg-ctrl1',
            correlationId: 'corr-probe-1',
            trustDomain: 'local-trusted',
          },
          {
            entryId: 'd-s1',
            physicalType: 'self-expression',
            actor: 'amadeus:language',
            audience: 'local-foreground-user',
            text: '已核对 17 个片段，目前进度 68%。',
            observedAt: now + 30,
            messageId: 'msg-spoken-7',
            causationId: si.value.intentId,
            correlationId: 'corr-probe-1',
            trustDomain: 'local-trusted',
          },
        ],
        /* Simulate broken deep memory retrieval -> basic workspace facts MUST stay intact! */
        queryDeepMemory: async () => {
          throw new Error('simulated-deep-memory-offline')
        },
      })

      /* Probe 1: "现在在做什么 / 进度如何" -> matches live frameRevision & activity without polling */
      const pProgress = await bc.answerUnderstandingProbe({
        question: '现在在做什么，进度如何？',
        audience: 'local-foreground-user',
        callerTrustDomain: 'local-trusted',
        nowMs: now + 40,
      })
      expect(pProgress.grounded).toBe(true)
      expect(pProgress.fabricated).toBe(false)
      expect(pProgress.modelPollsPerformed).toBe(0)
      expect(pProgress.deepRetrievalDegraded).toBe(true)
      expect(pProgress.frameRevision).toBe(ws.snapshot().frameRevision)
      expect(pProgress.answerSummary).toContain('68%')
      expect(pProgress.answerSummary).not.toContain('INTERNAL_WATCH_CONTROL_DO_NOT_SHOW')

      /* Probe 2: "刚才为什么这么说" -> traces SpeechIntent + messageId + causationId */
      const pWhy = await bc.answerUnderstandingProbe({
        question: '刚才为什么这么说？',
        audience: 'local-foreground-user',
        callerTrustDomain: 'local-trusted',
        nowMs: now + 45,
      })
      expect(pWhy.grounded).toBe(true)
      expect(pWhy.causalAnchors.some((a) => a.messageId === 'msg-spoken-7' && a.causationId === si.value.intentId)).toBe(true)
      expect(pWhy.evidenceIds).toContain('ev-checksum-7')

      /* Probe 3: "那句话是谁说的" -> distinguishes human vs self-expression & excludes internal-control */
      const pWho = await bc.answerUnderstandingProbe({
        question: '那句话是谁说的？',
        targetSnippet: 'Check all 25 media clips',
        audience: 'local-foreground-user',
        callerTrustDomain: 'local-trusted',
        nowMs: now + 50,
      })
      expect(pWho.grounded).toBe(true)
      expect(pWho.speakerAttribution?.actor).toBe('principal:owner')
      expect(pWho.speakerAttribution?.physicalType).toBe('human-utterance')

      const pWhoSelf = await bc.answerUnderstandingProbe({
        question: '那句话是谁说的？',
        targetSnippet: '已核对 17 个片段',
        audience: 'local-foreground-user',
        callerTrustDomain: 'local-trusted',
        nowMs: now + 51,
      })
      expect(pWhoSelf.speakerAttribution?.actor).toBe('amadeus:language')
      expect(pWhoSelf.speakerAttribution?.physicalType).toBe('self-expression')

      /* Probe 4: Never fabricates unhappened event */
      const pUnknown = await bc.answerUnderstandingProbe({
        question: '昨天发射火星火箭的进度如何？',
        targetSnippet: '火星火箭发射',
        audience: 'local-foreground-user',
        callerTrustDomain: 'local-trusted',
        nowMs: now + 55,
      })
      expect(pUnknown.known).toBe(false)
      expect(pUnknown.fabricated).toBe(false)
      expect(pUnknown.confirmedFacts).toHaveLength(0)

      /* Also verify core-plugin exposes behavioralContext directly on the host core instance */
      expect(typeof core.behavioralContext?.buildBehavioralContext).toBe('function')
      expect(typeof core.behavioralContext?.chainedRecall).toBe('function')
    } finally {
      core.disposeAll()
      await core.hostMemoryRuntime.dispose()
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('G5-05: Adversarial security & isolation regression (internal-record packets, ref-graph link filtering, fail-closed trustDomain, cross-audience isolation, causalEntries accuracy, non-clobbering session sync)', async () => {
    const now = 1_765_000_500_000
    const workspace = createGlobalWorkspace({ principalId: 'owner', personaId: 'amadeus', nowMs: now })
    const threads = createThreadSubscriptionEngine({ principalId: 'owner', now: () => now })
    try {
      /* 1. internal-record temporal packet (even with provenance='user') MUST be classified internal-control and NEVER leak into language */
      workspace.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-internal-monologue',
          tier: 'component-gw',
          nodeId: 'router-internal-monologue',
          stage: 'thinking',
          summary: 'RECORD #12 internal router reasoning: do not show human',
          dataPurpose: 'internal-record',
          observedAt: now + 10,
          deltaMs: 10,
          expiresAt: now + 60_000,
          provenance: 'user',
          generation: 0,
          correlationId: 'corr-adv-1',
        }),
        { bucketKey: 'router:monologue', nowMs: now + 10 },
      )

      /* 1b. Plain-prose internal-record packet (ZERO regex markers — pure mechanical dataPurpose='internal-record' + tfp: activity mirror!) */
      workspace.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-plain-router-monologue',
          tier: 'component-gw',
          nodeId: 'amadeus-router-internal',
          stage: 'thinking',
          summary: 'Plain prose router strategy note without any RECORD prefix',
          dataPurpose: 'internal-record',
          observedAt: now + 12,
          deltaMs: 2,
          expiresAt: now + 60_000,
          provenance: 'inference',
          generation: 0,
          correlationId: 'corr-adv-1b',
        }),
        { bucketKey: 'router:monologue', nowMs: now + 12 },
      )

      /* 2. Cross-audience isolation: channel:im-room-A packet MUST NOT leak to im-room-B */
      workspace.submitTemporalPacket(
        createTemporalFoldedPacket({
          messageId: 'pkt-room-a',
          tier: 'component-gw',
          nodeId: 'channel:im-room-A',
          stage: 'received',
          summary: 'Room A private external topic',
          observedAt: now + 20,
          deltaMs: 10,
          expiresAt: now + 60_000,
          provenance: 'fact',
          generation: 0,
          correlationId: 'corr-room-a',
          expandRef: { handleId: 'h-room-a', trustDomain: 'external-untrusted' },
        }),
        { bucketKey: 'channel:im-room-A', nowMs: now + 20 },
      )

      /* 3. Production causalEntries: speech-intent-issued MUST NOT be treated as self-expression, and external surface MUST NOT misattribute to local-foreground-user */
      const extSi = workspace.issueSpeechIntent({
        audience: 'im-room-A',
        purpose: 'answer',
        evidenceIds: [],
        commitmentIds: [],
        allowedClaimScope: 'facts-only',
        correlationId: 'corr-room-a',
        nowMs: now + 30,
      })
      expect(extSi.ok).toBe(true)
      if (!extSi.ok) throw new Error('extSi failed')
      workspace.recordDispatchLifecycle({
        stage: 'dispatch-confirmed',
        messageId: 'msg-ext-room-a',
        causationId: extSi.value.intentId,
        correlationId: 'corr-room-a',
        targetSurface: 'im-room-A',
        detail: 'Reply strictly for Room A',
        timestampMs: now + 35,
      })

      /* 4. Live commitment with rich indexed session + revoked thread subscription */
      const th = threads.ensureThread({ sourceId: 'src-1', externalThreadKey: 'th-1', title: 'Live Thread #1', nowMs: now })
      workspace.adoptCommitment({
        commitmentId: 'commit-live-1',
        summary: 'Active live commitment',
        boundSessionId: 'worker-live-1',
        evidenceIds: ['ev-live-1'],
        correlationId: 'corr-live-1',
        nowMs: now,
      })
      const subRes = threads.subscribe({
        threadId: th.threadId,
        workerId: 'worker-live-1',
        commitmentId: 'commit-live-1',
        mode: 'action',
        allowedScope: { actions: ['run'], sourceIds: ['src-1'] },
        grantRevision: 1,
        nowMs: now,
      })
      expect(subRes.ok).toBe(true)
      if (subRes.ok) threads.unsubscribe(subRes.value.subscriptionId, now + 5)

      const engine = createBehavioralContextEngine({ workspace, threadSubscriptions: threads })

      /* Index rich session summary BEFORE calling chainedRecall while commitment is STILL bound -> syncDerivedReferences MUST NOT clobber it! */
      engine.indexReferenceNode({
        refId: 'session:worker-live-1',
        kind: 'session',
        summary: 'RICH_SESSION_SUMMARY: inspected parser and applied fix',
        status: 'running-step-2',
        trustDomain: 'local-trusted',
        observedAt: now + 40,
        links: [],
      })

      /* Public node linking to a local-trusted private node -> external-untrusted MUST NOT see forbidden targetRefId in node.links or traversedLinks! */
      engine.indexReferenceNode({
        refId: 'event:pub-root',
        kind: 'event',
        summary: 'Public root event',
        trustDomain: 'external-untrusted',
        observedAt: now + 41,
        links: [{ targetRefId: 'session:worker-live-1', relation: 'secret-internal-link' }],
      })

      /* Check 1: Language view for local-foreground-user excludes internal-record packet AND excludes Room A expression AND excludes speech-intent-issued */
      const localLang = await engine.buildBehavioralContext({
        role: 'language',
        audience: 'local-foreground-user',
        callerTrustDomain: 'local-private',
        nowMs: now + 100,
      })
      expect(localLang.inlinedItems.some((it) => it.summary.includes('RECORD #12'))).toBe(false)
      expect(localLang.renderedSummary).not.toContain('RECORD #12')
      /* Pure mechanical dataPurpose='internal-record' plain prose MUST NOT leak via mirrored tfp: activity into activeWork, inlinedItems, renderedSummary, or probe! */
      expect(localLang.activeWork.some((w) => w.progress.includes('Plain prose router strategy note'))).toBe(false)
      expect(localLang.inlinedItems.some((it) => it.summary.includes('Plain prose router strategy note'))).toBe(false)
      expect(localLang.renderedSummary).not.toContain('Plain prose router strategy note')
      const probeCheck = await engine.answerUnderstandingProbe({
        question: '现在在做什么？',
        audience: 'local-foreground-user',
        callerTrustDomain: 'local-private',
        nowMs: now + 101,
      })
      expect(probeCheck.answerSummary).not.toContain('Plain prose router strategy note')
      expect(localLang.recentExpressionsToAudience.some((e) => e.messageId === 'msg-ext-room-a')).toBe(false)
      expect(localLang.recentExpressionsToAudience.some((e) => e.entryId.includes('speech-intent-issued'))).toBe(false)
      /* local-private is recognized as a local trust domain! */
      expect(localLang.activeWork.some((w) => w.commitmentId === 'commit-live-1')).toBe(true)

      /* Check 2: Fail-closed when callerTrustDomain is omitted/empty! */
      const omittedTd = await engine.buildBehavioralContext({
        role: 'gw',
        audience: 'im-room-B',
        nowMs: now + 100,
      })
      expect(omittedTd.callerTrustDomain).toBe('external-untrusted')
      expect(omittedTd.activeWork).toHaveLength(0)
      expect(omittedTd.roleSpecific.gw?.commitmentsCount).toBe(0)
      expect(omittedTd.roleSpecific.gw?.spotlightTargetId).toBeNull()

      /* Check 3: Cross-audience isolation: Room B cannot see Room A packet or Room A expression */
      const roomB = await engine.buildBehavioralContext({
        role: 'language',
        audience: 'im-room-B',
        callerTrustDomain: 'external-untrusted',
        nowMs: now + 100,
      })
      expect(roomB.inlinedItems.some((it) => it.summary.includes('Room A'))).toBe(false)
      expect(roomB.renderedSummary).not.toContain('Room A')

      /* Check 4: expandReferenceHop & chainedRecall strip forbidden local-trusted links for external-untrusted callers */
      const pubHop = engine.expandReferenceHop('event:pub-root', { callerTrustDomain: 'external-untrusted' })
      expect(pubHop.ok).toBe(true)
      expect(pubHop.node?.links).toHaveLength(0)
      expect(pubHop.nextHops).toHaveLength(0)

      const pubChain = engine.chainedRecall({ startRefId: 'event:pub-root', maxHops: Number.NaN, callerTrustDomain: 'external-untrusted' })
      expect(pubChain.ok).toBe(true)
      expect(pubChain.traversedLinks).toHaveLength(0)
      expect(pubChain.visitedNodes[0]?.links).toHaveLength(0)

      /* Check 4b: Cross-audience reference-graph isolation on auto-indexed channel event:* and expression:* nodes! */
      const roomBEventDeny = engine.expandReferenceHop('event:pkt-room-a', {
        callerTrustDomain: 'external-untrusted',
        audience: 'im-room-B',
      })
      expect(roomBEventDeny.ok).toBe(false)
      expect(roomBEventDeny.code).toBe('trust-domain-forbidden')

      const roomBExprDeny = engine.chainedRecall({
        startRefId: 'expression:msg-ext-room-a',
        callerTrustDomain: 'external-untrusted',
        audience: 'im-room-B',
      })
      expect(roomBExprDeny.ok).toBe(false)
      expect(roomBExprDeny.code).toBe('trust-domain-forbidden')

      const roomAEventAllow = engine.expandReferenceHop('event:pkt-room-a', {
        callerTrustDomain: 'external-untrusted',
        audience: 'im-room-A',
      })
      expect(roomAEventAllow.ok).toBe(true)
      expect(roomAEventAllow.node?.summary).toContain('Room A')

      /* Check 5: syncDerivedReferences preserves rich session summary AND includes revoked thread-subscription edge! */
      const thHop = engine.expandReferenceHop(`thread:${th.threadId}`, { callerTrustDomain: 'local-trusted' })
      expect(thHop.ok).toBe(true)
      expect(thHop.nextHops.some((h) => h.refId === 'commitment:commit-live-1' && h.relation === 'revoked-commitment')).toBe(true)

      const liveChain = engine.chainedRecall({ startRefId: `thread:${th.threadId}`, maxHops: 3, callerTrustDomain: 'local-trusted' })
      const sessNode = liveChain.visitedNodes.find((n) => n.refId === 'session:worker-live-1')
      expect(sessNode?.summary).toBe('RICH_SESSION_SUMMARY: inspected parser and applied fix')

      /* Check 6: expandSpilledRef blocks internal-control for language role */
      const routerSpill = await engine.buildBehavioralContext({
        role: 'router',
        callerTrustDomain: 'local-trusted',
        maxBytes: 512,
        nowMs: now + 100,
      })
      const internalSpill = routerSpill.spilledRefs.find((s) => s.physicalType === 'internal-control')
      if (internalSpill) {
        const blocked = await engine.expandSpilledRef(internalSpill.refId, {
          callerTrustDomain: 'local-trusted',
          role: 'language',
          audience: 'local-foreground-user',
        })
        expect(blocked.ok).toBe(false)
        expect(blocked.code).toBe('internal-control-forbidden')
      }
    } finally {
      workspace.dispose()
    }
  })
})
