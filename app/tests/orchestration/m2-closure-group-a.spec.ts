import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const REPO_ROOT = resolve(process.cwd(), '..')
const BUNDLE_ROOT = join(REPO_ROOT, 'bundles', 'amadeus')
const CLIENT_JS_PATH = join(BUNDLE_ROOT, 'client.js')
const SPEECH_PIPELINE_PATH = join(BUNDLE_ROOT, 'components', 'output', 'speaker', 'speech-output-pipeline.js')
const VISUAL_BUF_PATH = join(BUNDLE_ROOT, 'components', 'input', 'sensory-vision', 'visual-buffer.js')
const WINDOW_NODE_PATH = join(BUNDLE_ROOT, 'components', 'input', 'sensory-vision', 'window-capture-node.js')
const WINDOW_PY_PATH = join(BUNDLE_ROOT, 'components', 'input', 'sensory-vision', 'local-window-capture.py')
const EXTERNAL_BRIDGE_PATH = '<AMADEUS_STUDIO_DIR>\\studio-bridge.js'
const EXTERNAL_PET_HTML_PATH = '<AMADEUS_STUDIO_DIR>\\web\\pet.html'

describe('Spec 021 Group A: Unified Speech Primitives, Zero Double-Play, Fault Isolation + ask_user_question, Work Sessionization & Dual-Tier Window Pipelines', () => {
  it('GA-T1 (A1+A2): UnifiedSpeechController exposes 5 thin high-freedom primitives with live played-cursor facts, and visual watches drop rigid once/continuous enums with hot-update & manual removal', async () => {
    const speechCtrlModPath = resolve(process.cwd(), 'src/orchestration/unified-speech-control.ts')
    expect(existsSync(speechCtrlModPath), `missing ${speechCtrlModPath}`).toBe(true)
    const { createUnifiedSpeechController } = await import('../../src/orchestration/unified-speech-control.ts')

    const emitted: Array<{ op: string; speechItemId?: string; text?: string; interrupt?: boolean }> = []
    const workspaceHeld: Array<{ summary: string; source: string }> = []
    let speaking = true
    const ctrl = createUnifiedSpeechController({
      getPlaybackFacts: () => ({
        isSpeaking: speaking,
        utteranceId: 'utt-live-1',
        playedSentenceIndex: 0,
        playedChars: 8,
        playedText: '正在为你播报第一句',
        unplayedTail: '以及后面的补充说明。',
      }),
      onSpeak: (cmd) => {
        emitted.push({ op: cmd.op, speechItemId: cmd.speechItemId, text: cmd.text, interrupt: cmd.interrupt })
      },
      onCancelSpeech: () => {
        speaking = false
        emitted.push({ op: 'cancel_speech' })
      },
      onHoldInWorkspace: (item) => {
        workspaceHeld.push({ summary: item.text, source: item.source })
      },
    })

    const facts = ctrl.readPlaybackFacts()
    expect(facts.isSpeaking).toBe(true)
    expect(facts.playedChars).toBe(8)
    expect(facts.unplayedTail).toContain('补充说明')

    /* Cognitive layer freely picks any of the 5 primitives regardless of speaking state */
    const r1 = ctrl.execute({ primitive: 'hold_in_workspace', source: 'task-update', text: '后台测试通过 12/12' })
    expect(r1.ok).toBe(true)
    expect(workspaceHeld).toHaveLength(1)

    const r2 = ctrl.execute({ primitive: 'queue_next', source: 'visual-watch', utteranceId: 'u-q', clauseIndex: 0, text: '顺便说一下你刚才竖了大拇指' })
    expect(r2.ok).toBe(true)
    expect(r2.speechItemId).toBe('u-q:0')

    const r3 = ctrl.execute({ primitive: 'omit_and_pivot', source: 'chat', utteranceId: 'u-p', clauseIndex: 0, text: '好，我先略过后面的直接回答你。' })
    expect(r3.ok).toBe(true)
    expect(emitted.some((e) => e.op === 'omit_and_pivot' && e.interrupt === true)).toBe(true)

    const r4 = ctrl.execute({ primitive: 'speak_now', interrupt: true, source: 'visual-watch', utteranceId: 'u-s', clauseIndex: 0, text: '真棒' })
    expect(r4.ok).toBe(true)
    expect(r4.speechItemId).toBe('u-s:0')

    const r5 = ctrl.execute({ primitive: 'cancel_speech', reason: 'user-emergency-stop' })
    expect(r5.ok).toBe(true)
    expect(speaking).toBe(false)

    /* A2: High-freedom visual watch has NO rigid once/continuous enum, supports updateWatch & manual removeWatch */
    const visMod = await import(pathToFileURL(VISUAL_BUF_PATH).href)
    const visNode = visMod.createVisualStreamNode({ nodeId: 'node.visual.streams' })
    const addRes = await visNode.control({
      action: 'modulatePolicy',
      requestMessageId: 'req-w1',
      policy: {
        addWatch: {
          watchId: 'w-open-1',
          stream: 'camera',
          condition: '看到我竖起大拇指时夸我一句',
          responseIntent: '真棒',
        },
      },
    })
    expect(addRes.ok).toBe(true)
    const active1 = visNode.listActiveWatches('camera')
    expect(active1).toHaveLength(1)
    expect('mode' in active1[0]).toBe(false)

    /* Cognitive layer can hot-update condition without removing/re-adding */
    const updRes = await visNode.control({
      action: 'modulatePolicy',
      requestMessageId: 'req-w2',
      policy: {
        updateWatch: {
          watchId: 'w-open-1',
          condition: '改为看到我比耶手势时再回应',
          responseIntent: '耶！',
        },
      },
    })
    expect(updRes.ok).toBe(true)
    expect(visNode.listActiveWatches('camera')[0].condition).toContain('比耶')

    /* Manual one-click removeWatch */
    const rmRes = await visNode.control({
      action: 'modulatePolicy',
      requestMessageId: 'req-w3',
      policy: { removeWatch: 'w-open-1' },
    })
    expect(rmRes.ok).toBe(true)
    expect(visNode.listActiveWatches('camera')).toHaveLength(0)
  })

  it('GA-T2 (A3 Black-Box): One sentence NEVER plays twice across clause/done/proactive/pet/fallback; playedSpeechItemIds suppresses duplicates with DUPLICATE_SUPPRESSED and 204 NEVER falls back to /api/tts', async () => {
    const pipeMod = await import(pathToFileURL(SPEECH_PIPELINE_PATH).href)
    const logs: string[] = []
    const origInfo = console.info
    console.info = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    }
    try {
      const pipe = pipeMod.createSpeechOutputPipeline({
        getSettings: () => ({ ttsEnabled: true, subtitleLanguage: 'zh', speechLanguage: 'follow-subtitle' }),
        resolveAudioOwner: () => ({ clientId: 'main-1', role: 'main' }),
      })

      /* First emission via 'clause' succeeds and gets canonical speechItemId = utt-dup-1:0 */
      const c1 = await pipe.prepareClause({
        source: 'clause',
        utteranceId: 'utt-dup-1',
        clauseIndex: 0,
        subtitleText: '这是一句绝对只能播报一次的测试语音。',
        speechText: '这是一句绝对只能播报一次的测试语音。',
      })
      expect(c1.accepted).toBe(true)
      expect(c1.speechItemId).toBe('utt-dup-1:0')

      /* Duplicate arrivals from done / proactive / pet / fallback MUST all be suppressed! */
      for (const triggerSource of ['done', 'proactive', 'pet', 'fallback']) {
        const dup = await pipe.prepareClause({
          source: triggerSource,
          utteranceId: 'utt-dup-1',
          clauseIndex: 0,
          subtitleText: '这是一句绝对只能播报一次的测试语音。',
          speechText: '这是一句绝对只能播报一次的测试语音。',
        })
        expect(dup.accepted).toBe(false)
        expect(dup.duplicate).toBe(true)
        expect(dup.speechItemId).toBe('utt-dup-1:0')
      }

      /* Server synth idempotency check also logs DUPLICATE_SUPPRESSED across /api/tts/stream & /api/tts fallback */
      const s1 = pipe.checkSynthIdempotency({ utteranceId: 'utt-dup-1', index: 0, triggerSource: 'clause' })
      expect(s1.duplicate).toBe(false)
      expect(s1.speechItemId).toBe('utt-dup-1:0')
      const s2 = pipe.checkSynthIdempotency({ utteranceId: 'utt-dup-1', index: 0, triggerSource: 'fallback' })
      expect(s2.duplicate).toBe(true)
      expect(s2.speechItemId).toBe('utt-dup-1:0')

      const diag = pipe.getDiagnostics()
      expect(diag.stats.dedupBlocked).toBeGreaterThanOrEqual(4)
      expect(diag.stats.synthDedupBlocked).toBeGreaterThanOrEqual(1)
      expect(logs.some((l) => l.includes('DUPLICATE_SUPPRESSED') && l.includes('utt-dup-1:0'))).toBe(true)
    } finally {
      console.info = origInfo
    }

    /* Verify client.js uses global window.__AMADEUS_PLAYED_SPEECH_IDS__, logs DUPLICATE_SUPPRESSED,
     * stops on 204 X-Amadeus-Dedup-Blocked without falling back to /api/tts, and guards WebAudio -> <audio> fallback! */
    const clientSrc = readFileSync(CLIENT_JS_PATH, 'utf8')
    expect(clientSrc).toContain('__AMADEUS_PLAYED_SPEECH_IDS__')
    expect(clientSrc).toContain('DUPLICATE_SUPPRESSED')
    expect(clientSrc).toContain('X-Amadeus-Dedup-Blocked')
    expect(clientSrc).toContain('playbackStarted')

    /* Verify studio-bridge.js /api/tts enforces checkSynthIdempotency too, and pet.html requires explicit owner match */
    const bridgeSrc = readFileSync(EXTERNAL_BRIDGE_PATH, 'utf8')
    expect(bridgeSrc).toContain("triggerSource: 'fallback'")
    const petSrc = readFileSync(EXTERNAL_PET_HTML_PATH, 'utf8')
    expect(petSrc).toContain('DUPLICATE_SUPPRESSED')
    expect(petSrc).toContain('effectiveOwner !== CLIENT_ID')
  })

  it('GA-T3 (A4 Black-Box): Child session errors/timeouts NEVER deadlock foreground chat, and official DSH user-questions/request waterfall captures multiple-choice questions and resumes source session on answer', async () => {
    const ctx = new Context()
    let waterfallHandler: ((req: Record<string, unknown>, next: () => Promise<unknown>) => Promise<unknown>) | null = null
    ;(ctx as unknown as Record<string, unknown>).on = (event: string, fn: unknown) => {
      if (event === 'user-questions/request') {
        waterfallHandler = fn as typeof waterfallHandler
      }
      return () => {}
    }

    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-a4', personaId: 'amadeus' })
    /* Register a managed session that will throw/stall AND ask a multiple-choice question */
    const managedSid = 'sess-a4-managed'
    const unmanagedSid = 'sess-a4-unmanaged'

    /* 1. Fault isolation: runWithSessionFaultBoundary catches sync throw, async rejection, and timeout without deadlocking */
    expect(typeof svc.runWithSessionFaultBoundary).toBe('function')
    const errRes = await svc.runWithSessionFaultBoundary(
      managedSid,
      'faulty-step',
      async () => {
        throw new Error('child-session-boom-ECONNRESET')
      },
      { timeoutMs: 200 },
    )
    expect(errRes.ok).toBe(false)
    expect(errRes.isolated).toBe(true)
    if (!errRes.ok) {
      expect(errRes.error).toContain('child-session-boom-ECONNRESET')
    }

    const timeoutRes = await svc.runWithSessionFaultBoundary(
      managedSid,
      'stalled-step',
      () => new Promise(() => {}),
      { timeoutMs: 40 },
    )
    expect(timeoutRes.ok).toBe(false)
    expect(timeoutRes.timedOut).toBe(true)
    expect(timeoutRes.isolated).toBe(true)

    /* Workspace received structured fault events while remaining responsive */
    const snapAfterFault = svc.workspace.snapshot()
    expect(snapAfterFault.situation.some((s) => s.provenance.summary.includes('child-session-boom-ECONNRESET'))).toBe(true)

    /* 2. Official DSH ask_user_question capture & answer takeover */
    expect(typeof svc.listPendingUserQuestions).toBe('function')
    expect(typeof svc.answerUserQuestion).toBe('function')
    svc.trackManagedSessionForQuestions(managedSid, '代码重构子会话')
    expect(waterfallHandler).not.toBeNull()

    /* Unmanaged session MUST transparently delegate to next() */
    let delegatedCalled = false
    const unmanagedResult = await waterfallHandler!(
      {
        agent: { id: unmanagedSid, session: { id: unmanagedSid } },
        questions: [{ id: 'q-other', question: 'Other?' }],
      },
      async () => {
        delegatedCalled = true
        return { answers: [{ id: 'q-other', selected: ['Yes'] }] }
      },
    )
    expect(delegatedCalled).toBe(true)
    expect((unmanagedResult as { answers: Array<{ id: string }> }).answers[0]?.id).toBe('q-other')

    /* Managed session question is captured into pending queue + Workspace and resumes cleanly when answered */
    const pendingPromise = waterfallHandler!(
      {
        agent: { id: managedSid, session: { id: managedSid } },
        wait: { callId: 'call-q-1' },
        questions: [
          {
            id: 'q-db',
            header: '选择迁移策略',
            question: '请确认数据库迁移方式',
            options: [
              { label: '渐进双写 (Recommended)', description: '零停机切换' },
              { label: '停机重建', description: '需短时维护窗口' },
            ],
            multiSelect: false,
          },
        ],
      },
      async () => {
        throw new Error('should-not-hit-next-for-managed-question')
      },
    )

    const pendingList = svc.listPendingUserQuestions()
    expect(pendingList).toHaveLength(1)
    expect(pendingList[0]!.sessionId).toBe(managedSid)
    expect(pendingList[0]!.questions[0]!.options).toHaveLength(2)

    const ansRes = await svc.answerUserQuestion({
      questionId: pendingList[0]!.questionId,
      answers: [{ id: 'q-db', selected: ['渐进双写 (Recommended)'] }],
      answeredBy: 'user-ui',
    })
    expect(ansRes.ok).toBe(true)
    const resumedAnswer = (await pendingPromise) as { answers: Array<{ id: string; selected: string[] }> }
    expect(resumedAnswer.answers[0]!.selected).toEqual(['渐进双写 (Recommended)'])
    expect(svc.listPendingUserQuestions()).toHaveLength(0)

    svc.workspace.dispose()
  })

  it('GA-T4 (A5): Independent work streams register as first-class WorkSessions with DSH-aligned governance while shared hardware peripherals are mechanically rejected', async () => {
    const wsRegPath = resolve(process.cwd(), 'src/orchestration/work-sessions.ts')
    expect(existsSync(wsRegPath), `missing ${wsRegPath}`).toBe(true)
    const { createWorkSessionRegistry } = await import('../../src/orchestration/work-sessions.ts')

    const reg = createWorkSessionRegistry()

    /* Shared peripherals MUST be rejected so they NEVER pollute the session rail */
    for (const peripheralKind of ['peripheral-mic', 'peripheral-camera', 'peripheral-speaker']) {
      const rej = reg.registerWorkSession({
        workSessionId: `ws-${peripheralKind}`,
        kind: peripheralKind as 'heterogeneous-watch',
        title: '共享外设',
      })
      expect(rej.ok).toBe(false)
      expect(rej.code).toBe('peripheral-excluded')
    }

    /* Independent work streams register cleanly */
    const w1 = reg.registerWorkSession({
      workSessionId: 'ws-doc-read-1',
      kind: 'document-reading',
      title: '长文档共读：SCHEMA-ORCHESTRATION-DESIGN.md',
      nodeId: 'node.workspace.viewport',
      permissionPreset: 'read-only',
    })
    const w2 = reg.registerWorkSession({
      workSessionId: 'ws-watch-arena',
      kind: 'heterogeneous-watch',
      title: '持续策略互动盯盘',
      nodeId: 'node.hetero.strategy-arena',
      permissionPreset: 'workspace-write',
    })
    expect(w1.ok).toBe(true)
    expect(w2.ok).toBe(true)

    reg.appendEntry('ws-doc-read-1', { role: 'system', text: '朗读至第 3 段游标 420' })
    expect(reg.listWorkSessions()).toHaveLength(2)

    const detail = reg.inspectWorkSession('ws-doc-read-1')
    expect(detail.ok).toBe(true)
    expect(detail.session?.entries.length).toBe(1)

    const arch = reg.archiveWorkSession('ws-doc-read-1', 'user-finished-reading')
    expect(arch.ok).toBe(true)
    expect(reg.listWorkSessions({ includeArchived: false })).toHaveLength(1)
    expect(reg.listWorkSessions({ includeArchived: true })).toHaveLength(2)
  })

  it('GA-T5 (A6 Black-Box): Multi-instance background window vision + Dual-Tier Self-Built Pipeline (Fast Tier zero-session token read & drain + Steady Tier GPU black-screen fallback & auto-archive)', async () => {
    expect(existsSync(WINDOW_PY_PATH), `missing ${WINDOW_PY_PATH}`).toBe(true)
    expect(existsSync(WINDOW_NODE_PATH), `missing ${WINDOW_NODE_PATH}`).toBe(true)
    const dualTierPath = resolve(process.cwd(), 'src/orchestration/dual-tier-pipeline.ts')
    expect(existsSync(dualTierPath), `missing ${dualTierPath}`).toBe(true)

    const [winMod, { createDualTierPipelineBuilder }] = await Promise.all([
      import(pathToFileURL(WINDOW_NODE_PATH).href),
      import('../../src/orchestration/dual-tier-pipeline.ts'),
    ])

    const ctx = new Context()
    const svc = new AmadeusOrchestrationService(ctx, { principalId: 'u-a6', personaId: 'amadeus' })

    /* 1. Multi-instance isolated window nodes (background window A has secret code, window B simulates GPU black screen) */
    const winNodeA = winMod.createWindowCaptureNode({
      hwnd: '0x100A',
      windowTitle: 'Amadeus-BG-Secret-Note',
      captureFn: async () => ({
        ok: true,
        hwnd: '0x100A',
        title: 'Amadeus-BG-Secret-Note',
        width: 800,
        height: 600,
        allBlack: false,
        stoleFocus: false,
        extractedText: '背景窗口暗号：AMADEUS-TOKEN-7749',
        imageDataUrl: 'data:image/jpeg;base64,HD_WIN_A_PRIVATE',
        fastImageDataUrl: 'data:image/jpeg;base64,FAST_WIN_A_PRIVATE',
        blockGrid: new Array(48).fill(120),
      }),
    })
    const winNodeB = winMod.createWindowCaptureNode({
      hwnd: '0x200B',
      windowTitle: 'GPU-Accelerated-App',
      captureFn: async () => ({
        ok: true,
        hwnd: '0x200B',
        title: 'GPU-Accelerated-App',
        width: 1280,
        height: 720,
        allBlack: true,
        stoleFocus: false,
        extractedText: '',
        imageDataUrl: 'data:image/jpeg;base64,BLACK_FRAME',
        fastImageDataUrl: 'data:image/jpeg;base64,BLACK_FRAME',
        blockGrid: new Array(48).fill(0),
      }),
    })
    svc.registerNode(winNodeA)
    svc.registerNode(winNodeB)

    let dshSessionsCreated = 0
    const archivedEphemeralIds: string[] = []
    const builder = createDualTierPipelineBuilder({
      amadeus: svc,
      delegateSteadyBuild: async ({ goal, reason }) => {
        dshSessionsCreated += 1
        const sid = `sess-steady-${dshSessionsCreated}`
        return {
          ok: true,
          ephemeralSessionId: sid,
          probeNodeId: 'node.probe.uia-fallback',
          verifiedSummary: `稳档 DSH 会话已针对「${reason}」构建 UIA 探针完成目标：${goal}`,
          autoArchived: true,
          onArchive: () => archivedEphemeralIds.push(sid),
        }
      },
    })

    /* 2. Fast Tier (Zero New DSH Session!): catalog_list -> topology_mount -> node_inspect -> topology_unmount */
    const cat = builder.catalogList()
    expect(cat.nodes.some((n: { nodeId: string }) => n.nodeId === 'node.visual.window:0x100A')).toBe(true)

    const mounted = await builder.topologyMount({
      pipelineId: 'pipe-bg-window-a',
      nodeIds: ['node.visual.window:0x100A'],
      reason: '读取后台记事本窗口暗号',
    })
    expect(mounted.ok).toBe(true)
    expect(mounted.tier).toBe('fast')
    expect(dshSessionsCreated).toBe(0)

    const inspected = await builder.nodeInspect('node.visual.window:0x100A', { filter: { refresh: true } })
    expect(inspected.ok).toBe(true)
    expect(JSON.stringify(inspected.slice)).toContain('AMADEUS-TOKEN-7749')
    expect(JSON.stringify(inspected.slice)).not.toContain('HD_WIN_A_PRIVATE')

    const unmounted = await builder.topologyUnmount('pipe-bg-window-a', 'task-done')
    expect(unmounted.ok).toBe(true)
    expect(unmounted.receipts.some((r: { state: string }) => r.state === 'quiescent')).toBe(true)
    expect(dshSessionsCreated).toBe(0)

    /* 3. Steady Tier escalation: GPU black screen (allBlack: true) triggers DSH Session assisted build + auto-archive */
    const gpuInsp = await builder.nodeInspect('node.visual.window:0x200B', { filter: { refresh: true } })
    const gpuSlice = (gpuInsp.slice ?? {}) as Record<string, unknown>
    expect(gpuSlice.allBlack).toBe(true)
    const steadyRes = await builder.buildAdaptive({
      pipelineId: 'pipe-gpu-app',
      goal: '读取 GPU 渲染后台窗口文本',
      candidateNodeIds: ['node.visual.window:0x200B'],
      observedFailure: gpuSlice.allBlack ? 'gpu-window-all-black' : undefined,
    })
    expect(steadyRes.ok).toBe(true)
    expect(steadyRes.tier).toBe('steady')
    expect(dshSessionsCreated).toBe(1)
    expect(steadyRes.autoArchived).toBe(true)
    expect(archivedEphemeralIds).toContain('sess-steady-1')

    svc.workspace.dispose()
  })
})
