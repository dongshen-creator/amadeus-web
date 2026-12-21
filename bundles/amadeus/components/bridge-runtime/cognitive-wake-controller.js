/* Phase C2 (Rv-5): Modular Perception Wake, Execution Continuity Pulse & Cognitive Event Controller
 * Extracted from studio-bridge.js to strip business decisions out of the HTTP/SSE transport shell. */

export function createCognitiveWakeController(deps) {
  const {
    amadeus,
    standingIntentionStore,
    getStandingIntentions,
    getPersistedSettings,
    getLastProactiveSpokenAt,
    setLastProactiveSpokenAt,
    getPerceptionMainBrainInFlight,
    setPerceptionMainBrainInFlight,
    setPerceptionMainBrainStartedAt,
    getScreenFrameBuffer,
    getCameraFrameBuffer,
    isDecoupledTalkerActive,
    dispatchAsyncRouterForUserTurn,
    triggerGwSpotlightTalker,
    getNativeRouter,
    submitBackgroundCandidateToWorkspace,
    createUnifiedProactiveRouterTurn,
    runNonBlockingBackgroundTurn,
    broadcastEvent,
    buildSanitizedState,
    buildSanitizedDshWorkspaceContext,
    runCompactFallbackPlan,
    visualStreamNode,
    chatLedger,
    getLastLlmConfig,
    emitProactiveSpokenMessage,
    recordChatEntry,
    executeForegroundSessionAction,
    collectOpenContinuityIncidents,
    continuityIncidentState,
    continuityCfg,
    durableExecutionStore,
    invokeJsonModel,
    stripAvatarControlTags,
    cognitiveEventLog,
  } = deps

  let continuityPulseInFlight = false
  let cognitiveEventSeq = 0
  const pendingPerceptionQueue = []
  const MAX_PENDING_PERCEPTION = 16

  const isHighPriorityPerception = (ev) =>
    Boolean(
      ev &&
        (ev.salience === 'urgent' ||
          (Array.isArray(ev.matchedWatchIds) && ev.matchedWatchIds.length > 0)),
    )

  const inspectProactiveEmitReceipt = (res) => {
    if (!res || typeof res !== 'object') {
      return { delivered: false, spokeAloud: false, deferred: false, blocked: true }
    }
    const blocked = Boolean(res.blocked === true)
    const deferred = Boolean(res.deferred === true || res.deliveryAction === 'defer-to-workspace')
    const delivered = !blocked && !deferred && res.ok !== false
    const spokeAloud = Boolean(delivered && (res.spokeAloud === true || res.speakAloud === true))
    return { delivered, spokeAloud, deferred, blocked }
  }

  const scheduleNextQueuedPerception = () => {
    if (getPerceptionMainBrainInFlight() || pendingPerceptionQueue.length === 0) return
    const nextEv = pendingPerceptionQueue.shift()
    if (!nextEv) return
    queueMicrotask(() => {
      void handlePerceptionViaMainBrain(nextEv)
        .catch(() => {})
        .finally(() => {
          /* Guarantee queue continues draining even when nextEv exited early before entering try/finally! */
          scheduleNextQueuedPerception()
        })
    })
  }

  const handlePerceptionViaMainBrain = async (perceptionEvent) => {
    if (!perceptionEvent) return { ok: false, skipped: true, admittedToGw: false, spokeAloud: false }
    /* W-3.4 (G8): When GW is disconnected / circuit-broken, run ONLY safe local-reflex & suspend all new commitments/expressions! */
    const reflexRt = amadeus?.reflexDegraded || null
    const gwDisconnected =
      (reflexRt && typeof reflexRt.isGwConnected === 'function' && !reflexRt.isGwConnected()) ||
      Boolean(typeof amadeus?.getCircuitBreakerState === 'function' && amadeus.getCircuitBreakerState()?.gwUnavailable)
    if (gwDisconnected) {
      const ts = Date.now()
      if (reflexRt && typeof reflexRt.triggerLocalReflex === 'function') {
        try {
          reflexRt.triggerLocalReflex({
            reflexId: `perc-reflex-${perceptionEvent.eventId || ts}`,
            capability: 'local-observe',
            triggerKind: `perception:${perceptionEvent.stream || 'unknown'}`,
            recordEvidence: true,
            handler: () => ({ summary: String(perceptionEvent.observation || '').slice(0, 140), observedAt: ts }),
          })
        } catch {}
      }
      if (reflexRt && typeof reflexRt.submitSubjectDecisionOrSideEffect === 'function') {
        try {
          reflexRt.submitSubjectDecisionOrSideEffect({
            attemptId: `perc-degraded-${perceptionEvent.eventId || ts}`,
            kind: 'external-expression',
            summary: String(perceptionEvent.observation || 'degraded-perception').slice(0, 140),
          })
        } catch {}
      }
      return {
        ok: true,
        admittedToGw: false,
        degradedSuspended: true,
        decision: 'degraded-local-hold',
        spokeAloud: false,
      }
    }
    /* G2 (IR-2B): Mechanical GW admission runs FIRST — even during cooldown, quiet mode, or in-flight slow cognition! */
    let admittedToGw = Boolean(perceptionEvent._admittedToGw)
    if (!admittedToGw && perceptionEvent.temporalPacket && typeof amadeus.submitTemporalPacket === 'function') {
      const tp = perceptionEvent.temporalPacket
      const curGen = typeof amadeus.currentGeneration === 'function' ? Math.max(1, Number(amadeus.currentGeneration()) || 1) : 1
      const stampedTp =
        typeof tp.generation === 'number' && tp.generation >= curGen
          ? tp
          : { ...tp, generation: curGen }
      const subRes = amadeus.submitTemporalPacket(stampedTp)
      if (subRes && subRes.ok === false && subRes.code !== 'duplicate-message') {
        return { ok: false, admittedToGw: false, code: subRes.code || 'gw-admission-rejected', spokeAloud: false }
      }
      admittedToGw = true
    }
    /* G2: Never drop important events while slow cognition is in-flight — enqueue into bounded priority queue! */
    if (getPerceptionMainBrainInFlight()) {
      const queuedCopy = admittedToGw ? { ...perceptionEvent, _admittedToGw: true } : { ...perceptionEvent }
      if (pendingPerceptionQueue.length >= MAX_PENDING_PERCEPTION) {
        const normalIdx = isHighPriorityPerception(queuedCopy)
          ? pendingPerceptionQueue.findIndex((p) => !isHighPriorityPerception(p))
          : -1
        if (normalIdx >= 0) pendingPerceptionQueue.splice(normalIdx, 1)
        else return { ok: false, queued: false, admittedToGw, code: 'busy', spokeAloud: false }
      }
      pendingPerceptionQueue.push(queuedCopy)
      return { ok: true, queued: true, admittedToGw, decision: 'queued-while-in-flight', spokeAloud: false }
    }
    const persistedSettings = getPersistedSettings()
    const matchedIds = Array.isArray(perceptionEvent.matchedWatchIds) ? perceptionEvent.matchedWatchIds : []
    const rawMatchedIntentions = standingIntentionStore.matchByWatchIds(matchedIds)
    const gwCommitments = typeof amadeus?.workspace?.listAdoptedCommitments === 'function' ? amadeus.workspace.listAdoptedCommitments() : []
    const stoppedWatchCmtIds = new Set(
      gwCommitments
        .filter((c) => c && (c.stoppedByHuman === true || c.status === 'cancelled'))
        .map((c) => c.commitmentId),
    )
    const matchedIntentions = rawMatchedIntentions.filter((it) => !stoppedWatchCmtIds.has(`watch-cmt:${it.watchId}`))
    const hasExplicitWatch = matchedIds.length > 0 || matchedIntentions.length > 0
    const hasExplicitSpeakWatch =
      matchedIds.length > 0 || matchedIntentions.some((it) => !it.silentActionOnly)
    const isExplicitWatchOrUrgent = hasExplicitWatch || perceptionEvent.salience === 'urgent'
    const restraint = String(persistedSettings.proactiveRestraint || 'balanced').trim().toLowerCase()
    const cooldown = Math.max(50, Number(persistedSettings.proactiveCooldownMs) || 45000)
    const lastSpoken = getLastProactiveSpokenAt()
    const dndSuppressed = Boolean(persistedSettings.doNotDisturb && perceptionEvent.salience !== 'urgent')
    const explicitSilent = Boolean(
      perceptionEvent.suppressExpression === true ||
        (matchedIntentions.length > 0 && matchedIntentions.every((it) => it.silentActionOnly === true)),
    )
    const expressionSuppressedByRestraint =
      dndSuppressed ||
      explicitSilent ||
      (!hasExplicitSpeakWatch &&
        ((restraint === 'quiet' && perceptionEvent.salience !== 'urgent') ||
          ((restraint === 'balanced' || restraint === 'active') && perceptionEvent.salience === 'none') ||
          (perceptionEvent.salience !== 'urgent' && lastSpoken > 0 && Date.now() - lastSpoken < cooldown)))
    /* Quiet/DND/cooldown suppresses ONLY expression; if no authorized action is pending either, absorb cleanly AFTER GW commit! */
    if (expressionSuppressedByRestraint && matchedIntentions.length === 0) {
      return {
        ok: true,
        admittedToGw,
        absorbed: true,
        attentionDecision: 'fold-to-bucket',
        actionDecision: 'none',
        expressionDecision: 'silent',
        decision: 'absorb-silently',
        reason: dndSuppressed ? 'dnd-active' : explicitSilent ? 'explicit-silent' : restraint === 'quiet' ? 'restraint-quiet' : 'proactive-cooldown',
        spokeAloud: false,
      }
    }
    setPerceptionMainBrainInFlight(true)
    setPerceptionMainBrainStartedAt(Date.now())
    const ctrl = new AbortController()
    const tm = setTimeout(() => ctrl.abort('perception-main-brain-timeout'), 16000)
    try {
      const latestBuf = perceptionEvent.stream === 'screen' ? getScreenFrameBuffer() : getCameraFrameBuffer()
      const latestFrame = latestBuf[latestBuf.length - 1] || null
      const handleHint = latestFrame?.handleId ? `，视觉句柄=${latestFrame.handleId}` : ''
      const matchedWatchDesc = Array.isArray(perceptionEvent.matchedWatches) && perceptionEvent.matchedWatches.length > 0
        ? `；命中视觉关注：${perceptionEvent.matchedWatches.map((w) => `${w.watchId}(${w.condition}${w.evidence ? `|证据:${w.evidence}` : ''})`).join('；')}` : ''
      const intentDesc = matchedIntentions.length > 0 ? `；命中你本人的前瞻承诺：${matchedIntentions.map((x) => `${x.triggerCondition} -> ${x.intentionText}`).join('；')}` : ''
      const silenceGuidance = hasExplicitWatch
        ? '。这是你主动登记的用户视觉关注刚刚发生上升沿命中，请立刻兑现承诺自然开口回应（并在需要时调用相应工具执行后续安排）。'
        : '。（若无需打扰，仅静默吸收进工作空间，严禁输出任何文本控制标记）'
      const triggerText = `[视觉感知事件] 画面=${perceptionEvent.stream}${handleHint}，客观观察=${perceptionEvent.observation}${matchedWatchDesc}${intentDesc}${silenceGuidance}`

      if (isDecoupledTalkerActive()) {
        /* G2: Route authorized commitment actions via structured internal trigger — NEVER disguise perception as userText human turn! */
        if (matchedIntentions.length > 0) {
          if (typeof amadeus.evaluateSelfDrivenGoal === 'function') {
            void amadeus.evaluateSelfDrivenGoal({
              triggerKind: 'spotlight-shift',
              sourceId: perceptionEvent.sourceNodeId || 'node.visual.streams',
              summary: `${perceptionEvent.observation}${intentDesc}`.slice(0, 260),
              evidenceHandleIds: latestFrame?.handleId ? [latestFrame.handleId] : [],
              nowMs: Date.now(),
            }).catch(() => {})
          }
          dispatchAsyncRouterForUserTurn({
            internalEvent: true,
            provenance: 'inference',
            sourceLabel: perceptionEvent.sourceNodeId || 'node.visual.streams',
            userText: triggerText,
            correlationId: `perc-${Date.now()}`,
            generation: amadeus.currentGeneration(),
            pickedFrames: latestFrame ? [latestFrame] : [],
          })
        }
        if (expressionSuppressedByRestraint) {
          return {
            ok: true,
            admittedToGw,
            attentionDecision: 'focus',
            actionDecision: matchedIntentions.length > 0 ? 'dispatch-worker' : 'none',
            expressionDecision: 'silent',
            decision: matchedIntentions.length > 0 ? 'act-only' : 'absorb-silently',
            spokeAloud: false,
          }
        }
        return await triggerGwSpotlightTalker({
          source: perceptionEvent.sourceNodeId || 'node.visual.streams',
          title: `视觉感知回应:${String(perceptionEvent.observation || '').slice(0, 28)}`,
          summary: `${perceptionEvent.observation}${matchedWatchDesc}`,
          salience: { mode: hasExplicitWatch ? 'prompted-target' : 'unprompted-anomaly', score: isExplicitWatchOrUrgent ? 0.94 : 0.78 },
          highPriority: isExplicitWatchOrUrgent,
          allowReplay: hasExplicitWatch,
          alreadySubmittedPacket: Boolean(admittedToGw),
        })
      }
      const nativeRouter = getNativeRouter()
      if (nativeRouter?.isAvailable?.()) {
        submitBackgroundCandidateToWorkspace({
          candidateId: `perc-${Date.now()}`,
          originId: perceptionEvent.sourceNodeId || 'node.visual.streams',
          summary: triggerText,
          priority: isExplicitWatchOrUrgent ? 90 : 55,
          classification: 'shared-workspace-fact',
        })
        const turn = createUnifiedProactiveRouterTurn({
          prefix: 'perc',
          source: perceptionEvent.sourceNodeId || 'node.visual.streams',
          title: `视觉感知回应:${String(perceptionEvent.observation || '').slice(0, 28)}`,
          isBackgroundPerception: true,
          isUrgent: perceptionEvent.salience === 'urgent',
          allowReplay: hasExplicitWatch,
          highPriority: !expressionSuppressedByRestraint && isExplicitWatchOrUrgent,
          semanticDecision: expressionSuppressedByRestraint ? 'act-only' : 'speak-now',
          semanticReason: perceptionEvent.observation,
          modelRouteUsed: 'dsh-native-router',
        })
        const fallbackWatchSpoken =
          !expressionSuppressedByRestraint && hasExplicitWatch
            ? `看到了，${String(perceptionEvent.observation || '触发条件命中').slice(0, 80)}。`
            : ''
        const out = await runNonBlockingBackgroundTurn(turn, triggerText, fallbackWatchSpoken)
        if (out?.spokenText && (out.spokeAloud || out.delivered)) setLastProactiveSpokenAt(Date.now())
        broadcastEvent('state', buildSanitizedState())
        return { ...out, admittedToGw }
      }

      const wsCtx = await buildSanitizedDshWorkspaceContext(persistedSettings.defaultWorkspaceId || null).catch(() => ({ workspaces: [], recentSessions: [] }))
      const planRes = await runCompactFallbackPlan({
        userText: triggerText, perceptionEvent, matchedWatches: perceptionEvent.matchedWatches || [],
        matchedStandingIntentions: matchedIntentions, standingIntentions: getStandingIntentions(),
        activeVisualWatches: visualStreamNode.listActiveWatches('all'), visionQualityMode: visualStreamNode.getQualityMode(),
        recentTurns: chatLedger.list(8).map((m) => ({ role: m.role, text: String(m.text || m.content || '').slice(0, 160) })),
        workspaces: (wsCtx.workspaces || []).slice(0, 10).map((w) => ({ id: w.id, title: w.title })),
        recentSessions: (wsCtx.recentSessions || []).slice(0, 10).map((s) => ({ sessionId: s.sessionId, title: s.title, running: s.running })),
      }, getLastLlmConfig(), ctrl.signal, 'perception-main-brain').catch((err) => ({ ok: false, message: err instanceof Error ? err.message : String(err) }))
      if (!planRes.ok || !planRes.parsed) {
        let errSpokeAloud = false
        if (!expressionSuppressedByRestraint && (matchedIds.length > 0 || matchedIntentions.length > 0)) {
          const errSpoken = `我看到「${perceptionEvent.observation}」了，但调度模型刚刚响应失败（${planRes.message || '超时'}），请稍候或再告诉我一声。`
          const errEmit = await emitProactiveSpokenMessage({ source: perceptionEvent.sourceNodeId || 'node.visual.streams', title: '视觉感知触发（规划暂未连通）', spokenText: errSpoken, semanticDecision: 'perception_planner_error_honest', semanticReason: String(planRes.message || 'planner-failed'), modelRouteUsed: 'unified-main-brain', allowReplay: true })
          errSpokeAloud = inspectProactiveEmitReceipt(errEmit).spokeAloud
        }
        return { ok: false, admittedToGw, error: planRes.message || 'planner-failed', decision: 'absorb-silently', spokeAloud: errSpokeAloud }
      }
      const parsed = planRes.parsed
      const actions = Array.isArray(parsed.actions) ? parsed.actions.slice(0, 4) : []
      const immediateSpoken =
        expressionSuppressedByRestraint || (parsed.decision === 'absorb-silently' && actions.length === 0)
          ? ''
          : String(parsed.spokenReply || parsed.spokenText || '').trim()
      let spokeAloud = false
      let textDelivered = false
      if (immediateSpoken) {
        const emitRes = await emitProactiveSpokenMessage({ source: perceptionEvent.sourceNodeId || 'node.visual.streams', title: `视觉感知回应:${String(perceptionEvent.observation || '').slice(0, 28)}`, spokenText: immediateSpoken, semanticDecision: actions.length > 0 ? 'perception_act_and_speak' : 'speak-now', semanticReason: String(parsed.reason || perceptionEvent.observation), modelRouteUsed: 'unified-main-brain', allowReplay: true })
        const rcpt = inspectProactiveEmitReceipt(emitRes)
        spokeAloud = rcpt.spokeAloud
        textDelivered = rcpt.delivered
        if (rcpt.delivered) setLastProactiveSpokenAt(Date.now())
      }
      const actionReceipts = []
      for (const act of actions) {
        try {
          const out = await executeForegroundSessionAction({ planned: act, dshWorkspaceContext: wsCtx, selectedWorkspaceId: persistedSettings.defaultWorkspaceId || null })
          if (out) actionReceipts.push(out)
        } catch (actErr) {
          actionReceipts.push({ ok: false, action: String(act?.action || 'unknown'), error: actErr instanceof Error ? actErr.message : String(actErr) })
        }
      }
      if (actionReceipts.length > 0 && typeof amadeus.submitTemporalPacket === 'function') {
        const nowTs = Date.now()
        amadeus.submitTemporalPacket(
          {
            protocolVersion: '1.0.0',
            tier: 'component-gw',
            nodeId: 'unified-main-brain',
            messageId: `msg-vis-rcpt-${nowTs}`,
            correlationId: perceptionEvent.eventId || `vis-${nowTs}`,
            causationId: perceptionEvent.eventId || null,
            generation: typeof amadeus.currentGeneration === 'function' ? Math.max(1, Number(amadeus.currentGeneration()) || 1) : 1,
            temporal: { observedAt: nowTs, deltaMs: 0, deltaBaseline: 'first', durationMs: 0, expiresAt: nowTs + 300_000 },
            folded: {
              stage: 'vision-action-receipt',
              summary: actionReceipts.map((r) => r.summary || `${r.action}:${r.ok ? 'ok' : r.error}`).join('；').slice(0, 210),
              provenance: 'tool',
              evidenceIds: [perceptionEvent.eventId || 'vision-act'],
            },
            salience: { mode: 'unprompted-anomaly', score: 0.35 },
            dataPurpose: 'internal-record',
          },
          { bucketKey: 'internal', nowMs: nowTs },
        )
      }
      const failedActs = actionReceipts.filter((r) => r && r.ok === false)
      if (!expressionSuppressedByRestraint && failedActs.length > 0) {
        const failEmit = await emitProactiveSpokenMessage({ source: 'unified-main-brain', title: '视觉触发任务执行失败', spokenText: `刚刚尝试执行动作失败了：${failedActs.map((f) => f.summary || f.error).join('；')}`, semanticDecision: 'perception_action_failed', semanticReason: failedActs[0].error || 'action-failed', modelRouteUsed: 'unified-main-brain', allowReplay: true })
        const fRcpt = inspectProactiveEmitReceipt(failEmit)
        if (fRcpt.spokeAloud) spokeAloud = true
        if (fRcpt.delivered) textDelivered = true
      }
      broadcastEvent('state', buildSanitizedState())
      return {
        ok: true,
        admittedToGw,
        attentionDecision: actions.length > 0 || spokeAloud || textDelivered ? 'focus' : 'fold-to-bucket',
        actionDecision: actions.length > 0 ? 'dispatch-worker' : 'none',
        expressionDecision: spokeAloud ? 'speak' : textDelivered ? 'text-only' : 'silent',
        decision: spokeAloud || textDelivered ? 'speak-now' : actions.length > 0 ? 'act-only' : 'absorb-silently',
        reason: String(parsed.reason || perceptionEvent.observation || 'unified-main-brain'),
        spokeAloud,
        textDelivered,
        spokenText: spokeAloud || textDelivered ? immediateSpoken : '',
        actionReceipts,
      }
    } finally {
      clearTimeout(tm)
      setPerceptionMainBrainInFlight(false)
      setPerceptionMainBrainStartedAt(0)
      scheduleNextQueuedPerception()
    }
  }

  const evaluateExecutionContinuityPulse = async ({ incidents = null, nowMs = Date.now() } = {}) => {
    if (continuityPulseInFlight) {
      return { ok: true, pulsed: false, skipped: 'in-flight', incidentCount: 0 }
    }
    continuityPulseInFlight = true
    try {
      const persistedSettings = getPersistedSettings()
      const rawActiveIncidents = Array.isArray(incidents)
        ? [...incidents]
        : collectOpenContinuityIncidents(nowMs, { includePaused: true })
      const rawActiveIds = new Set(rawActiveIncidents.map((x) => String(x?.incidentId || '').trim()).filter(Boolean))
      for (const oldId of [...continuityIncidentState.keys()]) {
        if (!rawActiveIds.has(oldId)) continuityIncidentState.delete(oldId)
      }
      const activeIncidents = rawActiveIncidents.filter((inc) => {
        const prev = continuityIncidentState.get(String(inc?.incidentId || '').trim())
        if (!prev || !prev.paused) return true
        return (Number(inc?.sinceAt) || 0) > (prev.lastPulseAt || 0)
      })

      const dueIncidents = []
      for (const inc of activeIncidents) {
        const id = String(inc?.incidentId || '').trim()
        if (!id) continue
        const prev = continuityIncidentState.get(id)
        if (!prev) {
          dueIncidents.push({ inc, pulseNo: 1, elapsedWaitMs: Math.max(0, nowMs - (Number(inc.sinceAt) || nowMs)) })
        } else if (prev.pulseCount < continuityCfg.maxPulsesPerIncident) {
          const waitRequired = continuityCfg.userUnreachableWaitMs * Math.pow(2, Math.max(0, prev.pulseCount - 1))
          if (nowMs - prev.lastPulseAt >= waitRequired) {
            dueIncidents.push({ inc, pulseNo: prev.pulseCount + 1, elapsedWaitMs: Math.max(0, nowMs - prev.firstSeenAt) })
          }
        } else if (!prev.paused) {
          continuityIncidentState.set(id, { ...prev, paused: true })
        }
      }
      if (dueIncidents.length === 0) {
        /* W-3.5 (G9): Zero-token idle cycle when no new evidence or due incidents exist! */
        const contRt = amadeus?.continuousSpeculative || null
        if (contRt && typeof contRt.listConcerns === 'function' && typeof contRt.evaluateIdleCycle === 'function') {
          try {
            for (const c of contRt.listConcerns()) {
              if (c && c.status !== 'wrapped-up' && c.status !== 'cancelled') {
                contRt.evaluateIdleCycle(c.concernId, { hasNewEvidence: false })
              }
            }
          } catch {}
        }
        return { ok: true, pulsed: false, incidentCount: activeIncidents.length, idleTokenCost: 0 }
      }

      /* W-3.5 (G9): Drive continuousSpeculative real 6-class continuous behavior decisions on due incidents! */
      const continuousDecisions = []
      const contRt = amadeus?.continuousSpeculative || null
      if (contRt && typeof contRt.registerConcern === 'function' && typeof contRt.advanceConcern === 'function') {
        for (const item of dueIncidents) {
          const cid = String(item.inc.taskId || item.inc.incidentId || `inc-${nowMs}`).trim()
          const concernId = `concern:${cid}`
          const kind = String(item.inc.kind || 'worker-blocked').toLowerCase()
          const decisionKind =
            kind.includes('complete') || kind.includes('ready')
              ? 'wrap-up'
              : kind.includes('human') || kind.includes('approval') || item.pulseNo >= continuityCfg.maxPulsesPerIncident
                ? 'request-human'
                : kind.includes('block') || kind.includes('fail') || kind.includes('stall')
                  ? 'switch-approach'
                  : 'wait-condition'
          try {
            if (!contRt.getConcern || !contRt.getConcern(concernId)) {
              contRt.registerConcern({
                concernId,
                commitmentId: `cmt:${cid}`,
                rootLineageId: `lin:${cid}`,
                objective: String(item.inc.title || cid).slice(0, 160),
                allowedScopes: ['continuity-pulse', 'worker-remediation'],
                grantRef: { grantId: `grant:${cid}`, scope: ['continuity-pulse', 'worker-remediation'], revision: 1, expiresAt: Math.max(nowMs, Date.now()) + 86_400_000 },
                evidenceIds: [String(item.inc.incidentId || cid)],
              })
            }
            const adv = contRt.advanceConcern({
              concernId,
              decision: decisionKind,
              requestedScope: 'continuity-pulse',
              evidenceIds: [`ev-${item.inc.incidentId || cid}-p${item.pulseNo}`],
              reason: String(item.inc.blockReason || item.inc.title || kind).slice(0, 140),
            })
            continuousDecisions.push({
              concernId,
              incidentId: String(item.inc.incidentId || cid),
              decision: decisionKind,
              ok: Boolean(adv?.ok),
              code: adv?.code || (adv?.ok ? 'ok' : 'rejected'),
            })
          } catch {
            /* isolate continuous decision error */
          }
        }
      }

      const currentPermissionPreset =
        (typeof amadeus.getAmadeusPermissionPreset === 'function' ? amadeus.getAmadeusPermissionPreset() : null) ||
        persistedSettings.amadeusPermissionPreset ||
        'workspace-write'
      for (const item of dueIncidents) {
        const id = String(item.inc.incidentId)
        const prev = continuityIncidentState.get(id)
        const reachedCap = item.pulseNo >= continuityCfg.maxPulsesPerIncident
        continuityIncidentState.set(id, {
          firstSeenAt: prev?.firstSeenAt ?? (Number(item.inc.sinceAt) || nowMs),
          lastPulseAt: nowMs,
          pulseCount: item.pulseNo,
          paused: reachedCap,
        })
        if (reachedCap && (id.startsWith('durable:') || id.startsWith('durable-stall:')) && item.inc.taskId && durableExecutionStore && typeof durableExecutionStore.getWork === 'function') {
          try {
            const w = durableExecutionStore.getWork(item.inc.taskId)
            if (w && w.stage !== 'completed' && w.stage !== 'cancelled') {
              durableExecutionStore.upsertWork({
                ...w,
                stage: 'waiting',
                assignmentStatus: 'ended',
                humanHoldReason: 'paused:pulse-cap-reached',
                updatedAt: nowMs,
              })
            }
          } catch {}
        }
      }
      const isFollowUpUnreachable = dueIncidents.some((d) => d.pulseNo >= 2)
      const factsSummary = dueIncidents
        .map(
          (d) =>
            `[${d.inc.kind}|第${d.pulseNo}次脉冲] ${d.inc.title || d.inc.taskId || '开放任务'}（阻塞原因=${d.inc.blockReason || '无进展'}，已等待=${Math.round(d.elapsedWaitMs / 1000)}s）`,
        )
        .join('；')
      if (typeof amadeus.publishSharedWorkspaceFact === 'function') {
        try {
          amadeus.publishSharedWorkspaceFact({
            originSessionId: 'amadeus-continuity-pulse',
            title: '执行连续性事实脉冲',
            summary: `${factsSummary}；当前权限档位=${currentPermissionPreset}`,
            classification: 'shared-workspace-fact',
          })
        } catch {}
      }
      const pulsePrompt = [
        `[执行连续性事实脉冲] ${factsSummary}。`,
        `当前 DSH 权限档位（permissionPreset）=${currentPermissionPreset}。`,
        isFollowUpUnreachable
          ? '用户已超过等待窗口暂未回复（失联等待中）。后台 Worker 状态由宿主事件驱动 0-token 折叠推入 GW，严禁循环轮询 worker_observe。请自主决策：先将该阻塞任务置为 waiting 并继续推进其他未阻塞任务、必要时单次 worker_steer 纠偏、或在当前已获授权权限档位内对非关键低风险项自行推进并留痕（严守 R-5：密钥/工作区围栏/read-only/高风险不可逆操作绝不越界）。若无需打扰仅静默吸收进工作空间，严禁输出文本控制标记。'
          : '请第一时间自然简洁地向用户告知该中断/阻塞事实，并自主决定是否先并行推进其他未阻塞任务。',
      ].join('\n')

      const nativeRouter = getNativeRouter()
      if (nativeRouter?.isAvailable?.()) {
        submitBackgroundCandidateToWorkspace({
          candidateId: `cont-pulse-${Date.now()}`,
          originId: 'amadeus-continuity-pulse',
          summary: factsSummary,
          priority: 82,
          classification: 'shared-workspace-fact',
        })
        const pulseTurn = createUnifiedProactiveRouterTurn({
          prefix: 'cont-pulse',
          source: 'execution-continuity-pulse',
          title: '执行连续性事实提醒',
          isContinuityPulse: true,
          isUrgent: false,
          allowReplay: false,
          highPriority: true,
          semanticDecision: 'continuity_fact_pulse',
          semanticReason: factsSummary.slice(0, 120),
          modelRouteUsed: 'dsh-native-router',
        })
        await runNonBlockingBackgroundTurn(pulseTurn, pulsePrompt, `后台任务提醒：${factsSummary.slice(0, 120)}`)
      }
      broadcastEvent('state', buildSanitizedState())
      return { ok: true, pulsed: true, pulseCount: dueIncidents.length, currentPermissionPreset, continuousDecisions }
    } finally {
      continuityPulseInFlight = false
    }
  }

  const wakeCognitiveEngineOnEvent = async ({ goal, event }) => {
    if (!goal || !event) return null
    const evKind = event.kind
    if (!['step-started', 'step-completed', 'completed', 'failed', 'needs-human', 'restart-recovery'].includes(evKind)) {
      return null
    }
    /* W-3.5 (G9): Advance continuousSpeculative concern on terminal/human-gate goal events. */
    const contRt = amadeus?.continuousSpeculative || null
    if (
      contRt &&
      typeof contRt.registerConcern === 'function' &&
      typeof contRt.advanceConcern === 'function' &&
      (evKind === 'completed' || evKind === 'failed' || evKind === 'needs-human')
    ) {
      try {
        const cid = String(goal.goalId || 'goal').trim()
        const concernId = `concern:goal:${cid}`
        if (!contRt.getConcern || !contRt.getConcern(concernId)) {
          contRt.registerConcern({
            concernId,
            commitmentId: `cmt:goal:${cid}`,
            rootLineageId: `lin:goal:${cid}`,
            objective: String(goal.title || goal.objective || cid).slice(0, 160),
            allowedScopes: ['goal-lifecycle'],
            grantRef: { grantId: `grant:goal:${cid}`, scope: ['goal-lifecycle'], revision: 1, expiresAt: Date.now() + 86_400_000 },
            evidenceIds: [`goal:${cid}:${evKind}`],
          })
        }
        contRt.advanceConcern({
          concernId,
          decision: evKind === 'completed' ? 'wrap-up' : evKind === 'needs-human' ? 'request-human' : 'switch-approach',
          requestedScope: 'goal-lifecycle',
          evidenceIds: [`goal:${cid}:${evKind}:${Date.now()}`],
          reason: String(goal.finalSummary || event.message || evKind).slice(0, 140),
        })
      } catch {
        /* isolate continuous update error */
      }
    }
    const persistedSettings = getPersistedSettings()
    const now = Date.now()
    const dndSuppressed = Boolean(persistedSettings.doNotDisturb && evKind !== 'needs-human')
    const pref = goal.reportingPreference || 'default'
    const prefNote = goal.reportingNote || ''
    const quietIntermediateByBudget =
      (evKind === 'step-started' && pref !== 'every-step') ||
      (evKind === 'step-completed' && (pref === 'default' || pref === 'final-only'))
    const wsSnap = amadeus.workspace.snapshot()
    const recentChat = chatLedger.recentForPrompt(6).map((m) => `${m.role}:${m.content.slice(0, 80)}`)
    const sys = [
      '你是 Amadeus 的统一事件唤醒认知决策引擎（高自由度主动决策）。',
      '每当后台多步计划发生中间步骤或终结事件时，你会结合 Global Workspace、该计划的 reportingPreference/reportingNote、最近对话与本次事实，自主决定此刻行动。',
      '只输出严格 JSON（禁止 Markdown）：',
      '{"action":"silent_absorb"|"proactive_speak","reason":"简短原因","spokenText":"仅当 action=proactive_speak 时输出 1~2 句自然简短口语，绝不包含方括号技术前缀"}',
      '决策原则：',
      '- 若 plan.reportingPreference 为 every-step（或 reportingNote 明确要求每一步都汇报进度）：在 step-completed 时应选择 proactive_speak 简短播报该步真实产出（若该步已是最后一步将在 completed 时汇总，可合并或清晰播报）；在 step-started 时通常 silent_absorb。',
      '- 若 plan.reportingPreference 为 final-only（或 reportingNote 明确要求过程免打扰、做完再说）：在 step-started / step-completed 等中间步骤必须选择 silent_absorb，仅在 completed / failed / needs-human 时选择 proactive_speak 一次性汇报。',
      '- 若 plan.reportingPreference 为 default：中间普通步骤优先 silent_absorb 保持克制，在 completed / failed / needs-human 时选择 proactive_speak 清晰汇报真实结果。',
    ].join('\n')
    const payloadObj = {
      eventKind: evKind,
      plan: {
        goalId: goal.goalId,
        title: goal.title,
        objective: goal.objective,
        status: goal.status,
        reportingPreference: pref,
        reportingNote: prefNote,
        currentStepIndex: goal.currentStepIndex,
        totalSteps: goal.steps.length,
        finalSummary: goal.finalSummary,
      },
      step: event.step
        ? {
            index: event.step.index,
            title: event.step.title,
            kind: event.step.kind,
            status: event.step.status,
            resultSummary: event.step.resultSummary,
            error: event.step.error,
          }
        : null,
      message: event.message || '',
      recentChat,
      activeIntents: (wsSnap.intents || []).filter((i) => i.status === 'active').map((i) => i.goal).slice(-3),
    }

    let chosenAction = 'silent_absorb'
    let reason = 'default-restraint'
    let spokenText = ''
    let modelRouteUsed = 'fallback'
    if (dndSuppressed) {
      reason = 'dnd-mechanical-floor'
    } else if (quietIntermediateByBudget) {
      chosenAction = 'silent_absorb'
      reason = 'attention-budget-quiet-intermediate'
      modelRouteUsed = 'attention-budget-guard'
    } else {
      const res = await invokeJsonModel({ system: sys, userPayload: payloadObj, maxTokens: 260, timeoutMs: 5000 })
      modelRouteUsed = res.route || 'fallback'
      if (res.ok && res.parsed) {
        if (res.parsed.action === 'proactive_speak' || res.parsed.action === 'silent_absorb') chosenAction = res.parsed.action
        if (typeof res.parsed.reason === 'string' && res.parsed.reason.trim()) reason = res.parsed.reason.trim().slice(0, 140)
        if (typeof res.parsed.spokenText === 'string') spokenText = stripAvatarControlTags(res.parsed.spokenText)
      } else if (pref === 'every-step' && evKind === 'step-completed') {
        chosenAction = 'proactive_speak'
        reason = 'offline-fallback-every-step'
        spokenText = `刚完成了「${event.step?.title || goal.title}」：${String(event.step?.resultSummary || event.message || '已完成').slice(0, 120)}`
      } else if (evKind === 'completed' || evKind === 'failed' || evKind === 'needs-human') {
        chosenAction = 'proactive_speak'
        reason = res.code === 'exception' ? 'timeout-fallback-terminal' : 'offline-fallback-terminal'
        spokenText = `「${goal.title}」${evKind === 'failed' ? '执行遇到问题' : '已经完成了'}：${String(goal.finalSummary || event.message || '').slice(0, 140)}`
      }
    }

    let spokeAloud = false
    let textDelivered = false
    let actualSpokenText = ''
    if (chosenAction === 'proactive_speak') {
      const finalSpoken =
        spokenText ||
        (evKind === 'step-completed'
          ? `刚完成了「${event.step?.title || goal.title}」：${String(event.step?.resultSummary || '').slice(0, 120)}`
          : `「${goal.title}」已有结果：${String(goal.finalSummary || event.message || '').slice(0, 140)}`)
      const emitRes = await emitProactiveSpokenMessage({
        source: 'async-react-cognitive-event',
        title: goal.title,
        spokenText: finalSpoken,
        taskId: goal.goalId,
        sessionId: event.step?.targetSessionId || null,
        status: goal.status === 'failed' ? 'error' : 'completed',
        semanticDecision: chosenAction,
        semanticReason: reason,
        modelRouteUsed,
      })
      const rcpt = inspectProactiveEmitReceipt(emitRes)
      spokeAloud = rcpt.spokeAloud
      textDelivered = rcpt.delivered
      actualSpokenText = rcpt.delivered ? finalSpoken : ''
    }

    cognitiveEventSeq += 1
    const entry = {
      id: `cog-ev-${now}-${cognitiveEventSeq}`,
      goalId: goal.goalId,
      goalTitle: goal.title,
      reportingPreference: pref,
      eventKind: evKind,
      stepIndex: event.step?.index ?? null,
      stepTitle: event.step?.title ?? null,
      action: chosenAction,
      attentionDecision: chosenAction === 'proactive_speak' ? 'focus' : 'fold-to-bucket',
      actionDecision: 'none',
      expressionDecision: spokeAloud ? 'speak' : textDelivered ? 'text-only' : 'silent',
      reason,
      spokeAloud,
      textDelivered,
      spokenText: actualSpokenText,
      modelRouteUsed,
      recordedAt: now,
    }
    cognitiveEventLog.push(entry)
    if (cognitiveEventLog.length > 80) cognitiveEventLog.splice(0, cognitiveEventLog.length - 80)
    broadcastEvent('cognitive_event_decision', entry)
    return entry
  }

  return {
    handlePerceptionViaMainBrain,
    evaluateExecutionContinuityPulse,
    wakeCognitiveEngineOnEvent,
  }
}
