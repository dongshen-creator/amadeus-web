/* Phase C2 (Rv-5): Modular Foreground Session Action Executor & Authorized Model Pool Guard
 * Extracted from studio-bridge.js to retire 950+ lines of business decision & session orchestration
 * logic from the thin HTTP/SSE transport shell without bloating core-plugin.ts. */

export function createForegroundSessionActionExecutor(deps) {
  const {
    amadeus,
    ACTION_NAME_ALIASES,
    visualStreamNode,
    upsertStandingIntention,
    durableExecutionStore,
    broadcastEvent,
    buildSanitizedState,
    purgePendingVisualProactive,
    getPersistedSettings,
    setPersistedSettings,
    savePersistedSettingsFileSafe,
    resolvedSettingsPath,
    knowledgeIndex,
    redactSecretTokens,
    isProtectedRouterSid,
    resolveAllowedSessionTarget,
    getObserveCursorCache,
    getAsyncReactEngine,
    upsertWatchPolicy,
    cancelGoalAndSessions,
    isCancelOrStopGoalIntent,
    resolveAllowedWorkspace,
    getCachedDshModelsForRouter,
    setCachedDshModelsForRouter,
    listDshModelsSafe,
    getFastDshModels,
    resolveAuthorizedFailoverModelsGlobal,
    subagentModelRouter,
    runTrackedDispatch,
    ephemeralSessionRegistry,
  } = deps

  const formatPromptWithRefsAndSkills = (basePrompt, plannedObj) => {
    const parts = []
    if (Array.isArray(plannedObj.referenceFiles) && plannedObj.referenceFiles.length > 0) {
      const mentions = plannedObj.referenceFiles
        .slice(0, 8)
        .map((p) => {
          const s = String(p || '').trim()
          if (!s) return ''
          return /\s/.test(s) ? `@"${s}"` : `@${s}`
        })
        .filter(Boolean)
      if (mentions.length > 0) parts.push(`参考文件：${mentions.join(' ')}`)
    }
    if (Array.isArray(plannedObj.skills) && plannedObj.skills.length > 0) {
      const sk = plannedObj.skills.slice(0, 4).map((s) => `/${String(s || '').replace(/^\/+/, '').trim()}`).filter((s) => s.length > 1)
      if (sk.length > 0) parts.push(`请优先参考并启用技能：${sk.join(' ')}`)
    }
    parts.push(String(basePrompt || ''))
    return parts.filter(Boolean).join('\n')
  }

  const maybeApplySessionControls = async (sid, plannedObj, isReusedSession) => {
    const hasControls = Boolean(
      (plannedObj.provider && plannedObj.model) ||
        plannedObj.reasoningEffort ||
        plannedObj.agentPreset ||
        plannedObj.mode ||
        plannedObj.permissionPreset ||
        Array.isArray(plannedObj.allowMcpServers) ||
        Array.isArray(plannedObj.mcpServers) ||
        Array.isArray(plannedObj.denyMcpServers),
    )
    if (!hasControls || typeof amadeus.configureDshSession !== 'function') return null
    return amadeus.configureDshSession({
      sessionId: sid,
      provider: plannedObj.provider,
      model: plannedObj.model,
      reasoningEffort: plannedObj.reasoningEffort,
      agentPreset: plannedObj.agentPreset || plannedObj.mode,
      permissionPreset: plannedObj.permissionPreset,
      isReusedSession,
      allowMcpServers: Array.isArray(plannedObj.allowMcpServers)
        ? plannedObj.allowMcpServers
        : Array.isArray(plannedObj.mcpServers)
          ? plannedObj.mcpServers
          : undefined,
      denyMcpServers: Array.isArray(plannedObj.denyMcpServers) ? plannedObj.denyMcpServers : undefined,
    })
  }

  const validateRequestedModelInAuthorizedPool = async (reqProvider, reqModel) => {
    const p = String(reqProvider || '').trim()
    const m = String(reqModel || '').trim()
    if (!p && !m) return { ok: true, resolved: null }
    const persistedSettings = getPersistedSettings()
    const cached = getCachedDshModelsForRouter()
    const discovered = cached.length > 0 ? cached : await listDshModelsSafe()
    if (discovered.length > 0) setCachedDshModelsForRouter(discovered)
    const customPool = Boolean(persistedSettings.subagentAllowedModelsCustom)
    const allowedConfigured = Array.isArray(persistedSettings.subagentAllowedModels)
      ? persistedSettings.subagentAllowedModels.filter(
          (x) => x && typeof x.provider === 'string' && x.provider.trim() && typeof x.model === 'string' && x.model.trim(),
        )
      : []
    const pool =
      customPool && allowedConfigured.length > 0
        ? allowedConfigured.map((x) => ({ provider: x.provider.trim(), model: x.model.trim() }))
        : discovered.map((x) => ({ provider: x.provider, model: x.model }))
    if (pool.length === 0) return { ok: true, resolved: p && m ? { provider: p, model: m } : null }
    const match = pool.find((x) => (!p || x.provider === p) && (!m || x.model === m))
    if (!match) {
      return {
        ok: false,
        code: 'unauthorized-model',
        rejectedRequestedModel: { provider: p || null, model: m || null },
        error: `R-5 机械拒绝：请求的模型 ${p || '*'}/${m || '*'} 不在已授权模型池内。`,
      }
    }
    return { ok: true, resolved: match }
  }

  return async function executeAction({ planned: rawPlanned, dshWorkspaceContext, selectedWorkspaceId }) {
    if (!rawPlanned || typeof rawPlanned.action !== 'string') return null
    const persistedSettings = getPersistedSettings()
    const asyncReactEngine = getAsyncReactEngine()
    const normAction = ACTION_NAME_ALIASES[rawPlanned.action.trim()] || rawPlanned.action.trim()
    const planned = {
      ...rawPlanned,
      action: normAction,
      prompt: rawPlanned.prompt || rawPlanned.instruction || rawPlanned.task || rawPlanned.message || '',
    }
    const workspaces = dshWorkspaceContext.workspaces ?? []
    const recentSessions = dshWorkspaceContext.recentSessions ?? []
    const activeTasks = typeof amadeus.listDshTasks === 'function' ? amadeus.listDshTasks() : []

    if (planned.action === 'add_visual_watch') {
      const condition = String(planned.condition || planned.target || planned.prompt || '').trim()
      if (!condition) return { ok: false, action: 'add_visual_watch', error: 'empty-condition', summary: '视觉盯梢条件不能为空。' }
      const watchId = String(planned.watchId || `vw-${Date.now()}`).trim()
      const streamVal = planned.stream === 'screen' ? 'screen' : planned.stream === 'camera' ? 'camera' : 'all'
      const intentionText = String(
        planned.intentionText ||
          planned.goalContext ||
          planned.responseIntent ||
          planned.reply ||
          planned.followUp ||
          planned.task ||
          planned.actionText ||
          '',
      ).trim()
      const ctrlRes = await visualStreamNode.control({
        action: 'modulatePolicy',
        requestMessageId: `add-watch-${Date.now()}`,
        policy: { addWatch: { watchId, stream: streamVal, condition, qualityHint: planned.qualityHint === 'high' ? 'high' : undefined } },
      })
      if (intentionText) upsertStandingIntention({ watchId, triggerCondition: condition, intentionText })
      if (durableExecutionStore && typeof durableExecutionStore.upsertWatch === 'function') {
        durableExecutionStore.upsertWatch({
          watchId,
          stream: streamVal,
          condition,
          ...(planned.qualityHint === 'high' ? { qualityHint: 'high' } : {}),
        })
      }
      broadcastEvent('state', buildSanitizedState())
      return {
        ok: Boolean(ctrlRes.ok), action: 'add_visual_watch', watchId, stream: streamVal, condition, intentionText,
        receipts: ctrlRes.receipts || [], receiptKind: 'control-applied',
        summary: `已挂载纯视觉关注条件（watchId=${watchId}，条件=${condition}）${intentionText ? `并在 GlobalWorkspace 登记前瞻承诺（${intentionText}）` : ''}，并取得 control-applied 回执。`,
      }
    }

    if (planned.action === 'update_visual_watch') {
      const watchId = String(planned.watchId || '').trim()
      if (!watchId) return { ok: false, action: 'update_visual_watch', error: 'missing-watch-id', summary: '更新视觉盯梢缺少 watchId。' }
      const ctrlRes = await visualStreamNode.control({
        action: 'modulatePolicy',
        requestMessageId: `upd-watch-${Date.now()}`,
        policy: { updateWatch: { watchId, ...(typeof planned.stream === 'string' ? { stream: planned.stream } : {}), ...(typeof planned.condition === 'string' ? { condition: planned.condition } : {}) } },
      })
      const nextIntention = String(planned.intentionText || planned.goalContext || planned.responseIntent || '').trim()
      if (nextIntention) upsertStandingIntention({ watchId, triggerCondition: planned.condition || '', intentionText: nextIntention })
      if (durableExecutionStore && typeof durableExecutionStore.upsertWatch === 'function' && typeof planned.condition === 'string' && planned.condition.trim()) {
        durableExecutionStore.upsertWatch({
          watchId,
          stream: typeof planned.stream === 'string' ? planned.stream : 'all',
          condition: planned.condition.trim(),
        })
      }
      broadcastEvent('state', buildSanitizedState())
      return { ok: Boolean(ctrlRes.ok), action: 'update_visual_watch', watchId, receipts: ctrlRes.receipts || [], receiptKind: 'control-applied', summary: `已热更新视觉盯梢条件 ${watchId}（control-applied）。` }
    }

    if (planned.action === 'answer_session_question') {
      const qid = String(planned.questionId || '').trim()
      if (!qid || typeof amadeus.answerUserQuestion !== 'function') return { ok: false, action: 'answer_session_question', error: 'missing-question-id-or-seam', summary: '无法回填会话选择题：缺少 questionId 或宿主未开启接缝。' }
      const resAns = await amadeus.answerUserQuestion({ questionId: qid, answers: Array.isArray(planned.answers) ? planned.answers : [], answeredBy: planned.delegated ? 'amadeus-delegated' : 'user-voice' })
      broadcastEvent('state', buildSanitizedState())
      return {
        ok: Boolean(resAns.ok), action: 'answer_session_question', questionId: qid, sessionId: resAns.sessionId || null,
        summary: resAns.ok ? `已将选择题 ${qid} 的答案精准回填至会话 ${resAns.sessionId || ''} 继续执行。` : `回填选择题失败：${resAns.error || 'unknown'}`,
      }
    }

    if (planned.action === 'node_inspect') {
      const nid = String(planned.nodeId || '').trim()
      if (!nid || typeof amadeus.inspectNode !== 'function') return { ok: false, action: 'node_inspect', error: 'missing-node-id', summary: '探查节点缺少 nodeId。' }
      const insp = await amadeus.inspectNode(nid, { filter: { refresh: Boolean(planned.refresh) }, maxItems: 8 })
      return { ok: Boolean(insp.ok), action: 'node_inspect', nodeId: nid, slice: insp.slice || null, summary: insp.ok ? `节点 ${nid} 切片：${JSON.stringify(insp.slice || {}).slice(0, 420)}` : `节点 ${nid} 探查失败：${insp.error || 'unknown'}` }
    }

    if (planned.action === 'node_control') {
      const nid = String(planned.nodeId || '').trim()
      const cmd = planned.cmd && typeof planned.cmd === 'object' ? planned.cmd : { action: planned.controlAction || 'pause', policy: planned.policy }
      if (!nid || typeof amadeus.controlNode !== 'function') return { ok: false, action: 'node_control', error: 'missing-node-id', summary: '节点控制缺少 nodeId。' }
      const cr = await amadeus.controlNode(nid, { ...cmd, requestMessageId: `node-ctrl-${nid}-${Date.now()}` })
      if (cmd.policy && (cmd.policy.removeWatch || cmd.policy.clearWatches)) purgePendingVisualProactive(cmd.policy.removeWatch || '')
      broadcastEvent('state', buildSanitizedState())
      return { ok: Boolean(cr.ok), action: 'node_control', nodeId: nid, receipts: cr.receipts || [], summary: cr.ok ? `已控制节点 ${nid} (${String(cmd.action)})` : `节点控制失败：${cr.error || 'unknown'}` }
    }

    if (planned.action === 'remove_visual_watch') {
      const targetId = String(planned.watchId || planned.condition || '').trim()
      purgePendingVisualProactive(targetId)
      const ctrlRes = await visualStreamNode.control({
        action: 'modulatePolicy',
        requestMessageId: `rm-watch-${Date.now()}`,
        policy: targetId ? { removeWatch: targetId } : { clearWatches: true },
      })
      broadcastEvent('state', buildSanitizedState())
      return {
        ok: Boolean(ctrlRes.ok), action: 'remove_visual_watch', watchId: targetId || 'all',
        receipts: ctrlRes.receipts || [], receiptKind: 'control-applied',
        summary: targetId ? `已取消视觉盯梢条件 ${targetId}。` : '已清空所有视觉盯梢条件。',
      }
    }

    if (planned.action === 'set_vision_quality') {
      const nextQ = ['auto', 'fast', 'high'].includes(planned.quality) ? planned.quality : 'high'
      const nextSettings = { ...persistedSettings, visionQualityMode: nextQ }
      setPersistedSettings(nextSettings)
      savePersistedSettingsFileSafe(nextSettings, resolvedSettingsPath)
      const ctrlRes = await visualStreamNode.control({
        action: 'modulatePolicy',
        requestMessageId: `set-vis-q-${Date.now()}`,
        policy: { defaultQuality: nextQ },
      })
      broadcastEvent('state', buildSanitizedState())
      return {
        ok: Boolean(ctrlRes.ok),
        action: 'set_vision_quality',
        quality: nextQ,
        receipts: ctrlRes.receipts || [],
        receiptKind: 'control-applied',
        summary: `已将视觉观察画质路线切换为 ${nextQ}（control-applied）。`,
      }
    }

    if (planned.action === 'epistemic_drill_down') {
      const q = String(planned.query || planned.topic || planned.prompt || '').trim()
      const wsTargets = Array.isArray(planned.workspaceIds) && planned.workspaceIds.length > 0
        ? workspaces.filter((w) => planned.workspaceIds.includes(w.id))
        : workspaces
      const drill = knowledgeIndex.epistemicDrillDownReadOnly({
        query: q,
        workspaces: wsTargets,
        maxFiles: 8,
        maxDepth: 4,
        maxCharsPerFile: 1200,
      })
      const sessionHits = []
      if (q && typeof amadeus.searchDshSessions === 'function') {
        const sHits = await amadeus.searchDshSessions(q).catch(() => [])
        for (const sh of (Array.isArray(sHits) ? sHits : []).slice(0, 4)) {
          sessionHits.push({
            kind: 'session-search',
            pointer: `session:${sh.sessionId}`,
            sourceRef: `session:${sh.sessionId}`,
            title: sh.sessionId,
            excerpt: redactSecretTokens(String(sh.snippet || '')).slice(0, 320),
            evidenceDepth: 'content-verified',
          })
        }
      }
      const allHits = [...(drill.hits || []), ...sessionHits].slice(0, 8)
      for (const h of allHits.slice(0, 3)) {
        if (h.excerpt && h.sourceRef) {
          knowledgeIndex.upsertUserFact({
            category: 'identity',
            key: `drill-${q.slice(0, 28)}-${h.sourceRef.slice(0, 24)}`,
            value: h.excerpt.replace(/\s+/g, ' ').slice(0, 220),
            provenance: 'fact',
            confidence: 0.9,
            volatility: 'static-content',
            evidenceDepth: 'content-verified',
            sourceRefs: [h.sourceRef],
          })
        }
      }
      const summaryLines = allHits.map((h) => `[src=${h.sourceRef}] ${h.title}: ${String(h.excerpt || '').replace(/\s+/g, ' ').slice(0, 240)}`)
      return {
        ok: true,
        action: 'epistemic_drill_down',
        query: q,
        evidenceDepth: allHits.length > 0 ? 'content-verified' : 'pointer-only',
        hitCount: allHits.length,
        sourceRefs: allHits.map((h) => h.sourceRef),
        hits: allHits,
        summary:
          allHits.length > 0
            ? `只读内容核验命中 ${allHits.length} 条（evidenceDepth=content-verified）：${summaryLines.join(' || ')}`
            : `已在授权工作区与历史会话中执行只读检索「${q}」，未发现包含该实体正文的文件或消息。`,
      }
    }

    if (planned.action === 'archive_session') {
      const sid = String(planned.sessionId || '').trim()
      if (!sid) return { ok: false, action: 'archive_session', error: 'missing-session-id', summary: '归档会话缺少 sessionId。' }
      if (isProtectedRouterSid(sid)) {
        return {
          ok: false,
          action: 'archive_session',
          code: 'protected-router-session',
          sessionId: sid,
          archived: false,
          summary: `R-5 机械保护：禁止归档当前活跃的 amadeus-router 主会话 (${sid})。`,
        }
      }
      if (typeof amadeus.archiveDshSession !== 'function') {
        return { ok: false, action: 'archive_session', code: 'unsupported', sessionId: sid, summary: '当前宿主未开放会话归档接口。' }
      }
      const resArch = await amadeus.archiveDshSession(sid, { stopActivity: Boolean(planned.stopActivity) })
      return {
        ok: Boolean(resArch.ok),
        action: 'archive_session',
        sessionId: sid,
        archived: Boolean(resArch.archived),
        ...(resArch.code ? { code: resArch.code } : {}),
        summary: resArch.ok
          ? `已通过 DSH 原生接口归档会话 ${sid}。`
          : `归档会话 ${sid} 失败（${resArch.code || 'error'}）：${resArch.message || ''}`,
      }
    }

    if (planned.action === 'configure_session') {
      const sid = String(planned.sessionId || '').trim()
      if (!sid) return { ok: false, action: 'configure_session', error: 'missing-session-id', summary: '配置会话缺少 sessionId。' }
      if (typeof amadeus.configureDshSession !== 'function') {
        return { ok: false, action: 'configure_session', code: 'unsupported', sessionId: sid, summary: '当前宿主未开放精细会话控制接口。' }
      }
      const cfg = await amadeus.configureDshSession({
        sessionId: sid,
        provider: planned.provider,
        model: planned.model,
        reasoningEffort: planned.reasoningEffort,
        agentPreset: planned.agentPreset || planned.mode,
        permissionPreset: planned.permissionPreset,
        isReusedSession: planned.isReusedSession !== false,
        allowMcpServers: Array.isArray(planned.allowMcpServers) ? planned.allowMcpServers : Array.isArray(planned.mcpServers) ? planned.mcpServers : undefined,
        denyMcpServers: Array.isArray(planned.denyMcpServers) ? planned.denyMcpServers : undefined,
      })
      return {
        ok: Boolean(cfg.ok),
        action: 'configure_session',
        sessionId: sid,
        applied: cfg.applied,
        unsupported: cfg.unsupported,
        errors: cfg.errors,
        summary: `已更新会话 ${sid} 配置：${JSON.stringify(cfg.applied)}${cfg.unsupported.length > 0 ? `；不支持项=${cfg.unsupported.join(',')}` : ''}`,
      }
    }

    if (planned.action === 'compact_session') {
      const sid = String(planned.sessionId || '').trim()
      if (!sid) return { ok: false, action: 'compact_session', error: 'missing-session-id', summary: '压缩会话缺少 sessionId。' }
      if (typeof amadeus.compactDshSession !== 'function') {
        return { ok: false, action: 'compact_session', code: 'unsupported', sessionId: sid, summary: '当前宿主未开放上下文压缩接口。' }
      }
      const comp = await amadeus.compactDshSession(sid)
      return {
        ok: Boolean(comp.ok),
        action: 'compact_session',
        sessionId: sid,
        compacted: Boolean(comp.compacted),
        ...(comp.code ? { code: comp.code } : {}),
        summary: comp.ok
          ? comp.compacted
            ? `已压缩会话 ${sid} 上下文。`
            : `会话 ${sid} 当前无需压缩（${comp.message || 'noop'}）。`
          : `压缩会话 ${sid} 失败：${comp.message || comp.code}`,
      }
    }

    if (planned.action === 'observe_session') {
      const requestedHandleId = typeof planned.handleId === 'string' ? planned.handleId.trim() : ''
      let sid = String(planned.sessionId || '').trim()
      if (!sid && requestedHandleId.startsWith('worker-detail:')) {
        sid = requestedHandleId.slice('worker-detail:'.length).trim()
      }
      let resolvedTitle = planned.title || null
      if (!sid && planned.title) {
        const resolved = await resolveAllowedSessionTarget({
          title: planned.title,
          workspaceId: planned.workspaceId,
          includeArchived: true,
        })
        if (!resolved.ok) {
          return {
            ok: false,
            verifiedRead: false,
            action: 'observe_session',
            code: resolved.code || 'session-not-found',
            error: resolved.error || 'session-not-found',
            summary: resolved.error || `未能匹配标题「${planned.title}」对应的 DSH 会话。`,
          }
        }
        sid = resolved.sessionId
        resolvedTitle = resolved.title || resolvedTitle
      }
      if (!sid) return { ok: false, verifiedRead: false, action: 'observe_session', error: 'missing-session-id', summary: '观测会话缺少 sessionId 或 title。' }
      if (typeof amadeus.observeDshSessionFull !== 'function') {
        return { ok: false, verifiedRead: false, action: 'observe_session', code: 'unsupported', sessionId: sid, summary: '当前宿主未开放全量会话观测接口。' }
      }
      const wantDrillDown = Boolean(planned.detail || requestedHandleId)
      const detailHandleId = requestedHandleId || `worker-detail:${sid}`
      const foldedDigest = typeof amadeus.getWorkerFoldedDigest === 'function' ? amadeus.getWorkerFoldedDigest(sid) : null
      const obs = await amadeus.observeDshSessionFull({
        sessionId: sid,
        maxMessages: Number(planned.maxMessages) || 20,
        foldThresholdChars: wantDrillDown ? 1200 : Number(planned.foldThresholdChars) || 240,
        expandSeqs: Array.isArray(planned.expandSeqs) ? planned.expandSeqs : undefined,
      })
      const archived = Boolean(obs?.archived)
      const msgList = Array.isArray(obs?.messages) ? obs.messages : []
      const toolList = Array.isArray(obs?.toolCalls) ? obs.toolCalls : []
      const hasContent = Boolean(obs?.ok) && (msgList.length > 0 || toolList.length > 0)
      if (!hasContent) {
        return {
          ok: false,
          verifiedRead: false,
          code: 'no-content-read',
          action: 'observe_session',
          sessionId: sid,
          archived,
          source: obs?.source || 'none',
          messageCount: msgList.length,
          toolCallCount: toolList.length,
          cursor: obs?.cursor ?? null,
          error: obs?.error || 'no-content-read',
          summary: `未能读取到会话 ${sid} 的有效消息或工具记录（archived=${archived}${obs?.error ? `, error=${obs.error}` : ''}）。${archived ? '如需恢复继续该会话，可先调用 session_unarchive。' : ''}`,
        }
      }
      const lastMsg = msgList[msgList.length - 1]
      const lastTool = toolList[toolList.length - 1]
      const currStage = foldedDigest?.stage || (archived ? 'archived' : 'active')
      const currSeq = Number(lastMsg?.seq ?? foldedDigest?.seq ?? msgList.length)
      const currDigest = [
        currStage,
        msgList.length,
        toolList.length,
        currSeq,
        String(lastMsg?.text || '').slice(-80),
        String(lastTool?.toolName || ''),
        String(lastTool?.resultSummary || '').slice(-40),
        foldedDigest?.statusDigest || '',
      ].join('|')
      const observeCache = getObserveCursorCache()
      const prevCursor = observeCache.get(sid)
      if (!wantDrillDown && prevCursor && prevCursor.stateDigest === currDigest) {
        prevCursor.repeatCount += 1
        prevCursor.lastBlockedAt = Date.now()
        return {
          ok: true,
          verifiedRead: true,
          unchanged: true,
          pollingBlocked: true,
          repeatCount: prevCursor.repeatCount,
          action: 'observe_session',
          sessionId: sid,
          stage: currStage,
          seq: currSeq,
          archived,
          detailHandleId,
          hint: '无新增进展，宿主会在状态变化时以 0-token 事件推送至 GW，请立即结束本轮等待，切勿继续轮询；若 GW 聚光灯需深钻完整细节请显式传 detail: true。',
          summary: `会话 ${sid} 状态无新增进展（stage=${currStage}, seq=${currSeq}），请立即结束本轮等待宿主事件推送，切勿继续轮询。`,
        }
      }
      observeCache.set(sid, {
        stateDigest: currDigest,
        seq: currSeq,
        stage: currStage,
        observedAt: Date.now(),
        repeatCount: 0,
      })
      const toolSummary = toolList
        .slice(-5)
        .map((t) => `${t.toolName}(${t.isError ? 'err' : 'ok'}):${String(t.resultSummary || '').slice(0, wantDrillDown ? 260 : 120)}`)
        .join(' ; ')
      const msgSummary = msgList
        .slice(wantDrillDown ? -8 : -4)
        .map((m) => `${m.role}[#${m.seq}]:${String(m.text || '').slice(0, wantDrillDown ? 320 : 140)}`)
        .join(' | ')
      return {
        ok: true,
        verifiedRead: true,
        unchanged: false,
        pollingBlocked: false,
        drillDown: wantDrillDown,
        detailHandleId,
        action: 'observe_session',
        sessionId: sid,
        stage: currStage,
        seq: currSeq,
        archived,
        source: obs.source,
        messageCount: msgList.length,
        toolCallCount: toolList.length,
        cursor: obs.cursor,
        summary: `已观测会话 ${sid}${archived ? '（已归档·只读，如需恢复可调用 session_unarchive）' : ''}（${msgList.length}条消息，${toolList.length}次工具调用）：消息=${msgSummary}${toolSummary ? `；工具=${toolSummary}` : ''}`,
      }
    }

    if (planned.action === 'deep_explore_knowledge') {
      if (!asyncReactEngine) {
        return { ok: false, action: 'deep_explore_knowledge', error: 'async-react-unavailable', summary: '多步 Async ReAct 引擎未就绪。' }
      }
      const wsIds = Array.isArray(planned.workspaceIds) ? planned.workspaceIds.filter(Boolean) : []
      const primaryWsId = wsIds[0] || planned.workspaceId || selectedWorkspaceId || workspaces[0]?.id || null
      const focusTopic = String(planned.focusTopic || planned.objective || planned.prompt || '全面了解用户真实背景、学业/研究方向、工作区与历史会话').slice(0, 320)
      const pref = ['default', 'every-step', 'final-only', 'custom'].includes(planned.reportingPreference)
        ? planned.reportingPreference
        : 'final-only'
      const goal = asyncReactEngine.createGoal({
        title: String(planned.title || '深度用户画像与知识索引调研').slice(0, 120),
        objective: focusTopic,
        source: 'user',
        workspaceId: primaryWsId,
        reportingPreference: pref,
        reportingNote: typeof planned.reportingNote === 'string' ? planned.reportingNote : null,
        steps: [
          { title: '步骤1-检查现有知识索引', kind: 'query-knowledge', prompt: focusTopic, targetWorkspaceId: primaryWsId },
          { title: '步骤2-深度阅读工作区与历史会话并提炼画像', kind: 'deep-explore', prompt: focusTopic, targetWorkspaceId: primaryWsId },
          { title: '步骤3-校验并汇总已沉淀的用户画像与项目全貌', kind: 'query-knowledge', prompt: '我是谁 个人 身份 项目 偏好 研究', targetWorkspaceId: primaryWsId },
        ],
      })
      return {
        ok: true,
        action: 'deep_explore_knowledge',
        goalId: goal.goalId,
        planId: goal.goalId,
        workspaceId: goal.workspaceId,
        status: goal.status,
        stepCount: goal.steps.length,
        reportingPreference: goal.reportingPreference,
        summary: `已启动持久化深度调研计划（planId=${goal.goalId}，共 ${goal.steps.length} 步），正在后台只读深入阅读授权工作区与历史会话并提炼真实用户画像。`,
      }
    }

    if (planned.action === 'update_watch_policy') {
      let targetSid =
        typeof planned.targetSessionId === 'string' && planned.targetSessionId.trim()
          ? planned.targetSessionId.trim()
          : typeof planned.sessionId === 'string' && planned.sessionId.trim()
            ? planned.sessionId.trim()
            : ''
      let matchedTitle = typeof planned.sessionTitle === 'string' ? planned.sessionTitle.trim() : null
      if (!targetSid && matchedTitle) {
        const byTitle = recentSessions.find(
          (s) => s && typeof s.title === 'string' && s.title.toLowerCase().includes(matchedTitle.toLowerCase()),
        )
        if (byTitle) {
          targetSid = byTitle.sessionId
          matchedTitle = byTitle.title || matchedTitle
        }
      } else if (targetSid && targetSid !== 'global') {
        const exact = recentSessions.find((s) => s.sessionId === targetSid)
        if (exact) {
          matchedTitle = exact.title || matchedTitle
        } else {
          const byTitle = recentSessions.find(
            (s) => s && typeof s.title === 'string' && s.title.toLowerCase().includes(targetSid.toLowerCase()),
          )
          if (byTitle) {
            targetSid = byTitle.sessionId
            matchedTitle = byTitle.title || matchedTitle
          }
        }
      }
      const mode = planned.cadenceMode === 'realtime-watch' ? 'realtime-watch' : 'ambient-low-friction'
      const directive =
        typeof planned.naturalDirective === 'string' && planned.naturalDirective.trim()
          ? planned.naturalDirective.trim()
          : typeof planned.reportingNote === 'string' && planned.reportingNote.trim()
            ? planned.reportingNote.trim()
            : ''
      return upsertWatchPolicy({
        targetSessionId: targetSid,
        sessionTitle: matchedTitle,
        cadenceMode: mode,
        naturalDirective: directive,
        active: planned.active !== false,
        explicitGlobal: planned.explicitGlobal === true,
        ...(typeof planned.expiresAt === 'number' ? { expiresAt: planned.expiresAt } : {}),
        ...(typeof planned.ttlMs === 'number' ? { ttlMs: planned.ttlMs } : {}),
        ...(typeof planned.commitmentId === 'string' ? { commitmentId: planned.commitmentId } : {}),
        ...(planned.scope && typeof planned.scope === 'object' ? { scope: planned.scope } : {}),
      })
    }

    if (planned.action === 'update_workspace_policy') {
      const note =
        typeof planned.naturalDirective === 'string' && planned.naturalDirective.trim()
          ? planned.naturalDirective.trim()
          : typeof planned.reportingNote === 'string' && planned.reportingNote.trim()
            ? planned.reportingNote.trim()
            : ''
      const pref = ['default', 'every-step', 'final-only', 'custom'].includes(planned.reportingPreference)
        ? planned.reportingPreference
        : 'default'
      if (planned.sessionId || planned.targetSessionId || note) {
        const watchOut = upsertWatchPolicy({
          targetSessionId: planned.targetSessionId || planned.sessionId || '',
          cadenceMode: pref === 'every-step' || pref === 'custom' ? 'realtime-watch' : 'ambient-low-friction',
          naturalDirective: note || `汇报策略更新为 ${pref}`,
          active: true,
          explicitGlobal: planned.explicitGlobal === true,
          ...(typeof planned.expiresAt === 'number' ? { expiresAt: planned.expiresAt } : {}),
          ...(typeof planned.ttlMs === 'number' ? { ttlMs: planned.ttlMs } : {}),
          ...(typeof planned.commitmentId === 'string' ? { commitmentId: planned.commitmentId } : {}),
          ...(planned.scope && typeof planned.scope === 'object' ? { scope: planned.scope } : {}),
        })
        if (asyncReactEngine) {
          const allGoals = asyncReactEngine.listGoals()
          const target =
            (planned.planId && allGoals.find((g) => g.goalId === planned.planId)) ||
            allGoals.find((g) => !['completed', 'failed', 'cancelled'].includes(g.status))
          if (target) {
            asyncReactEngine.updateGoalPolicy(target.goalId, { reportingPreference: pref, reportingNote: note || null })
          }
        }
        return watchOut
      }
      if (!asyncReactEngine) {
        return { ok: false, action: 'update_workspace_policy', error: 'async-react-unavailable', summary: '无法更新计划策略。' }
      }
      const allGoals = asyncReactEngine.listGoals()
      const target =
        (planned.planId && allGoals.find((g) => g.goalId === planned.planId)) ||
        allGoals.find((g) => !['completed', 'failed', 'cancelled'].includes(g.status))
      if (target) {
        const updated = asyncReactEngine.updateGoalPolicy(target.goalId, { reportingPreference: pref, reportingNote: note || null })
        return {
          ok: Boolean(updated),
          action: 'update_workspace_policy',
          goalId: target.goalId,
          planId: target.goalId,
          reportingPreference: pref,
          summary: `已更新计划「${target.title}」（planId=${target.goalId}）的汇报策略为 ${pref}${note ? `（${note}）` : ''}。`,
        }
      }
      return {
        ok: false,
        action: 'update_workspace_policy',
        code: 'no-active-target',
        error: '未找到进行中的目标计划或指定会话',
        summary: '当前没有找到进行中的多步计划，也未指定目标会话，未能落地观测策略。',
      }
    }

    if (planned.action === 'cancel_goal_and_sessions') {
      return cancelGoalAndSessions({
        goalId: planned.goalId || planned.planId || null,
        sessionId: planned.sessionId || planned.targetSessionId || null,
        cancelAll: Boolean(planned.cancelAll) || (!planned.goalId && !planned.planId && !planned.sessionId && !planned.targetSessionId),
        reason: String(planned.reason || 'user-requested-stop').slice(0, 160),
      })
    }

    if (planned.action === 'start-react-goal' || planned.action === 'create_or_advance_plan') {
      if (isCancelOrStopGoalIntent(planned.title, planned.objective || planned.prompt)) {
        return cancelGoalAndSessions({
          goalId: planned.goalId || planned.planId || null,
          sessionId: planned.sessionId || planned.targetSessionId || null,
          cancelAll: true,
          reason: `r5-mechanical-redirect:${String(planned.title || planned.objective || 'stop').slice(0, 100)}`,
        })
      }
      if (!asyncReactEngine) {
        return { ok: false, action: planned.action, error: 'async-react-unavailable', summary: '多步 Async ReAct 引擎未就绪。' }
      }
      const wsPick = resolveAllowedWorkspace(planned.workspaceId, String(planned.objective || planned.prompt || ''), selectedWorkspaceId)
      if (!wsPick.ok && wsPick.unauthorized) {
        return { ok: false, action: planned.action, error: wsPick.reason, summary: wsPick.reason }
      }
      const ws = wsPick.workspace
      const safeWsId = ws?.id || (Array.isArray(persistedSettings.allowedWorkspaceIds) && persistedSettings.allowedWorkspaceIds.length > 0 ? null : selectedWorkspaceId || null)
      const pref = ['default', 'every-step', 'final-only', 'custom'].includes(planned.reportingPreference)
        ? planned.reportingPreference
        : 'default'
      const rawSteps = Array.isArray(planned.steps) && planned.steps.length > 0
        ? planned.steps.map((s, idx) => ({
            title: String(s.title || `步骤${idx + 1}`).slice(0, 120),
            kind: ['worker-session', 'read-session', 'query-knowledge', 'explore-workspace', 'deep-explore', 'verify', 'synthesize'].includes(s.kind)
              ? s.kind
              : 'worker-session',
            prompt: String(s.prompt || planned.objective || planned.prompt || ''),
            targetSessionId: s.sessionId || s.targetSessionId || null,
            targetWorkspaceId: resolveAllowedWorkspace(s.workspaceId || s.targetWorkspaceId || safeWsId || null).workspace?.id || safeWsId || null,
          }))
        : [
            { title: '步骤1-调研现状', kind: 'worker-session', prompt: `先只读调研现状：${String(planned.objective || planned.prompt || '')}`, targetWorkspaceId: safeWsId },
            { title: '步骤2-执行操作', kind: 'worker-session', prompt: `基于调研结果执行任务：${String(planned.objective || planned.prompt || '')}`, targetWorkspaceId: safeWsId },
            { title: '步骤3-验证结果', kind: 'verify', prompt: `核验产出结果并汇总结论：${String(planned.objective || planned.prompt || '')}`, targetWorkspaceId: safeWsId },
          ]
      const goal = asyncReactEngine.createGoal({
        title: String(planned.title || '多步自主目标').slice(0, 120),
        objective: String(planned.objective || planned.prompt || planned.title || ''),
        source: 'user',
        workspaceId: safeWsId,
        reportingPreference: pref,
        reportingNote: typeof planned.reportingNote === 'string' ? planned.reportingNote : null,
        steps: rawSteps,
      })
      return {
        ok: true,
        action: planned.action,
        goalId: goal.goalId,
        planId: goal.goalId,
        workspaceId: goal.workspaceId,
        status: goal.status,
        stepCount: goal.steps.length,
        reportingPreference: goal.reportingPreference,
        summary: `已创建持久化多步 Async ReAct 计划「${goal.title}」（planId=${goal.goalId}，共 ${goal.steps.length} 步，汇报策略=${goal.reportingPreference}），已在后台启动执行。`,
      }
    }

    if (planned.action === 'create-session') {
      const wsPick = resolveAllowedWorkspace(planned.workspaceId, String(planned.prompt || ''), selectedWorkspaceId)
      if (!wsPick.ok && wsPick.unauthorized) {
        return { ok: false, verified: false, action: 'create-session', error: wsPick.reason, summary: wsPick.reason }
      }
      const ws = wsPick.workspace
      const allowedWsIds = Array.isArray(persistedSettings.allowedWorkspaceIds)
        ? persistedSettings.allowedWorkspaceIds.map((x) => String(x || '').trim()).filter(Boolean)
        : []
      const safeCreateWsId = ws?.id ?? (allowedWsIds.length > 0 ? null : selectedWorkspaceId ?? null)
      const enrichedCreatePrompt = formatPromptWithRefsAndSkills(planned.prompt || '', planned)
      const fastModels = getFastDshModels()
      const discoveredModels = fastModels.length > 0 ? fastModels : await listDshModelsSafe()
      setCachedDshModelsForRouter(discoveredModels)
      if (planned.strictModelAuth && (planned.provider || planned.model)) {
        const authCheck = await validateRequestedModelInAuthorizedPool(planned.provider, planned.model)
        if (!authCheck.ok) {
          return {
            ok: false,
            verified: false,
            code: authCheck.code,
            action: 'create-session',
            rejectedRequestedModel: authCheck.rejectedRequestedModel,
            error: authCheck.error,
            summary: authCheck.error,
          }
        }
      }
      const hasExplicitCallerModel = Boolean(String(planned.provider || '').trim() && String(planned.model || '').trim())
      const authorizedSpreadPool = await resolveAuthorizedFailoverModelsGlobal(discoveredModels)
      const routeDecision = subagentModelRouter.routeModel({
        prompt: enrichedCreatePrompt,
        title: planned.title || '',
        complexityHint: planned.complexityHint || '',
        requestedProvider: planned.provider || '',
        requestedModel: planned.model || '',
      })
      const effectivePlanned = hasExplicitCallerModel
        ? { ...planned, provider: String(planned.provider).trim(), model: String(planned.model).trim() }
        : routeDecision?.ok && routeDecision.routedModel
          ? { ...planned, provider: routeDecision.routedModel.provider, model: routeDecision.routedModel.model }
          : planned
      const dispatchTitle = String(planned.title || '前景调度新任务').slice(0, 48)
      const res = await runTrackedDispatch(
        'dispatchDshTask:create-session',
        { action: 'create-session', title: dispatchTitle, workspaceId: safeCreateWsId },
        () =>
          amadeus.dispatchDshTask({
            ...(safeCreateWsId ? { workspaceId: safeCreateWsId } : {}),
            ...(allowedWsIds.length > 0 ? { allowedWorkspaceIds: allowedWsIds } : {}),
            ...(ws?.path ? { cwd: ws.path } : {}),
            ...(hasExplicitCallerModel
              ? { provider: String(planned.provider).trim(), model: String(planned.model).trim() }
              : {
                  authorizedModels: authorizedSpreadPool,
                  ...(routeDecision?.ok && routeDecision.routedModel ? { preferredModel: routeDecision.routedModel } : {}),
                }),
            ...(planned.explicitStrategy === true ? { explicitStrategy: true } : {}),
            ...(planned.reasoningEffort ? { reasoningEffort: String(planned.reasoningEffort).trim() } : {}),
            ...(planned.agentPreset ? { agentPreset: String(planned.agentPreset).trim() } : {}),
            ...(planned.systemPrompt ? { systemPrompt: String(planned.systemPrompt) } : {}),
            ...(Array.isArray(planned.allowedTools) && planned.allowedTools.length > 0 ? { allowedTools: planned.allowedTools } : {}),
            mode: 'queue',
            title: dispatchTitle,
            prompt: enrichedCreatePrompt,
          }),
      )
      if (res?.ok && res.value && res.value.sessionId) {
        const ctrlOut = await maybeApplySessionControls(res.value.sessionId, effectivePlanned, false)
        const createReason = String(planned.createReason || (planned.forceNewSession ? 'explicit-new-session' : 'no-matching-topic-session'))
        const isEphemeral = planned.ephemeral === true && planned.persistent !== true
        if (isEphemeral && res.value.sessionId) {
          ephemeralSessionRegistry.registerEphemeral({
            sessionId: res.value.sessionId,
            taskId: res.value.taskId,
            title: String(planned.title || '前景调度临时会话').slice(0, 80),
            workspaceId: res.value.workspaceId ?? ws?.id ?? null,
            routedModel: routeDecision?.routedModel || null,
            routingReason: routeDecision?.routingReason || 'create-session-pool-route',
            complexity: routeDecision?.complexity || 'standard',
            poolSource: routeDecision?.poolSource || 'dsh-native',
            rejectedRequestedModel: routeDecision?.rejectedRequestedModel || null,
          })
        }
        if (typeof amadeus.upsertSessionBinding === 'function' && res.value.sessionId) {
          try {
            amadeus.upsertSessionBinding({
              bindingKey: `topology:worker:${res.value.sessionId}`,
              sessionId: res.value.sessionId,
              sessionTitle: dispatchTitle,
              role: 'worker-session',
              workspaceId: res.value.workspaceId ?? ws?.id ?? undefined,
              trustDomain: 'local-trusted',
              state: 'active',
            })
          } catch {}
        }
        if (durableExecutionStore && typeof durableExecutionStore.upsertWork === 'function') {
          try {
            durableExecutionStore.upsertWork({
              workId: res.value.taskId,
              sessionId: res.value.sessionId,
              title: dispatchTitle,
              stage: 'working',
              assignmentStatus: 'running',
            })
          } catch {}
        }
        return {
          ok: true,
          verified: true,
          action: 'create-session',
          sessionId: res.value.sessionId,
          taskId: res.value.taskId,
          workspaceId: res.value.workspaceId ?? ws?.id ?? null,
          workspaceTitle: res.value.workspaceTitle ?? ws?.title ?? '默认工作区',
          status: res.value.status,
          ephemeral: isEphemeral,
          routedModel: routeDecision?.routedModel || null,
          routingReason: routeDecision?.routingReason || '',
          rejectedRequestedModel: routeDecision?.rejectedRequestedModel || null,
          createReason,
          ...(ctrlOut ? { sessionControl: ctrlOut } : {}),
          summary: `已在工作区「${res.value.workspaceTitle ?? ws?.title ?? '默认'}」成功创建并派发新 DSH 会话（sessionId=${res.value.sessionId}, taskId=${res.value.taskId}, routedModel=${routeDecision?.routedModel ? `${routeDecision.routedModel.provider}/${routeDecision.routedModel.model}` : 'default'}, ephemeral=${isEphemeral}, createReason=${createReason}）。`,
        }
      }
      const failErr = res?.message || res?.code || 'create-session-failed'
      return { ok: false, verified: false, action: 'create-session', workspaceId: ws?.id ?? selectedWorkspaceId ?? null, error: failErr, summary: `尝试新建 DSH 会话失败（已自动重试）：${failErr}` }
    }

    if (planned.action === 'continue-session') {
      let sid = String(planned.sessionId || '').trim()
      let resolvedTitle = planned.title || null
      if (!sid && planned.title) {
        const resolved = await resolveAllowedSessionTarget({
          title: planned.title,
          workspaceId: planned.workspaceId,
          includeArchived: true,
        })
        if (!resolved.ok) {
          return {
            ok: false,
            verified: false,
            action: 'continue-session',
            code: resolved.code || 'session-not-found',
            error: resolved.error || 'session-not-found',
            summary: resolved.error || `未找到标题匹配「${planned.title}」的目标会话。`,
          }
        }
        sid = resolved.sessionId
        resolvedTitle = resolved.title || resolvedTitle
      }
      if (!sid) return { ok: false, verified: false, action: 'continue-session', error: 'missing-session-id', summary: '未找到要续接的目标老会话 ID 或标题。' }
      if (resolvedTitle && !planned.title) planned.title = resolvedTitle
      if (planned.strictModelAuth && (planned.provider || planned.model)) {
        const authCheck = await validateRequestedModelInAuthorizedPool(planned.provider, planned.model)
        if (!authCheck.ok) {
          return {
            ok: false,
            verified: false,
            code: authCheck.code,
            action: 'continue-session',
            sessionId: sid,
            rejectedRequestedModel: authCheck.rejectedRequestedModel,
            error: authCheck.error,
            summary: authCheck.error,
          }
        }
      }
      /* HF-1: Unarchive non-frozen archived session BEFORE applying session controls, and refresh ephemeral activity timestamp. */
      if (typeof amadeus.listArchivedDshSessionIds === 'function' && amadeus.listArchivedDshSessionIds().includes(sid)) {
        if (typeof amadeus.isDshSessionFrozen === 'function' && amadeus.isDshSessionFrozen(sid)) {
          return { ok: false, verified: false, action: 'continue-session', sessionId: sid, code: 'session-frozen', error: 'session-frozen', summary: `目标归档会话 ${sid} 已被显式冻结，已跳过自动解档。` }
        }
        if (typeof amadeus.unarchiveDshSession === 'function') {
          const unarch = await amadeus.unarchiveDshSession(sid)
          if (!unarch?.ok) {
            return { ok: false, verified: false, action: 'continue-session', sessionId: sid, code: unarch?.code || 'unarchive-failed', error: unarch?.message || 'unarchive-failed', summary: `自动解档会话 ${sid} 失败：${unarch?.message || 'unarchive-failed'}` }
          }
        }
      }
      if (ephemeralSessionRegistry && typeof ephemeralSessionRegistry.touchActivity === 'function') {
        ephemeralSessionRegistry.touchActivity(sid)
      }
      const ctrlOut = await maybeApplySessionControls(sid, planned, true)
      const enrichedContinuePrompt = formatPromptWithRefsAndSkills(planned.prompt || '请继续当前任务并汇报最新进展。', planned)
      const res = await runTrackedDispatch(
        'steerDshTask:continue-session',
        { action: 'continue-session', sessionId: sid, title: String(planned.title || sid).slice(0, 48) },
        () => amadeus.steerDshTask({ sessionId: sid, text: enrichedContinuePrompt }),
      )
      if (res?.ok && res.value && res.value.sessionId) {
        const reuseReason = String(planned.reuseReason || 'topic-session-reuse')
        return {
          ok: true,
          verified: true,
          action: 'continue-session',
          sessionId: res.value.sessionId,
          taskId: res.value.taskId,
          workspaceTitle: res.value.workspaceTitle ?? planned.title ?? sid,
          status: res.value.status,
          reuseReason,
          ...(ctrlOut ? { sessionControl: ctrlOut } : {}),
          summary: `已优先复用既有 DSH 会话「${planned.title || res.value.workspaceTitle || sid}」（sessionId=${res.value.sessionId}, taskId=${res.value.taskId}, reuseReason=${reuseReason}），指令已送达执行。`,
        }
      }
      const contFailErr = res?.message || res?.code || 'continue-session-failed'
      return { ok: false, verified: false, action: 'continue-session', sessionId: sid, error: contFailErr, summary: `唤醒/续接既有 DSH 会话 ${sid} 失败（已自动重试）：${contFailErr}` }
    }

    if (planned.action === 'read-session') {
      const sid = String(planned.sessionId || '').trim()
      if (!sid) {
        return { ok: false, action: 'read-session', error: 'missing-session-id', summary: '未找到要读取的会话 ID。' }
      }
      const tail = await amadeus.readDshSessionTail(sid, 6)
      if (tail.ok) {
        const lastMsg = [...(tail.messages || [])].reverse().find((m) => m.text && m.text.trim())
        const excerpt = lastMsg ? `${lastMsg.role}: ${redactSecretTokens(lastMsg.text).slice(0, 180)}` : '该会话暂无新回复消息'
        return {
          ok: true,
          action: 'read-session',
          sessionId: sid,
          messageCount: tail.messageCount,
          live: tail.live,
          summary: `已读取会话「${planned.title || sid}」（共 ${tail.messageCount} 条消息，live=${tail.live}），最新进展：${excerpt}`,
        }
      }
      return {
        ok: false,
        action: 'read-session',
        sessionId: sid,
        error: tail.error || 'read-session-failed',
        summary: `读取会话 ${sid} 失败：${tail.error || '未知错误'}`,
      }
    }

    if (planned.action === 'cancel-session') {
      const task =
        (planned.taskId && activeTasks.find((t) => t.taskId === planned.taskId)) ||
        (planned.sessionId && activeTasks.find((t) => t.sessionId === planned.sessionId)) ||
        activeTasks.find((t) => t.status === 'running' || t.status === 'queued')
      if (!task) {
        return { ok: false, action: 'cancel-session', error: 'no-running-task', summary: '当前没有运行中的受管后台任务可停止。' }
      }
      const cancelled = amadeus.cancelDshTask(task.taskId)
      return {
        ok: Boolean(cancelled.ok),
        action: 'cancel-session',
        sessionId: task.sessionId,
        taskId: task.taskId,
        summary: cancelled.ok
          ? `已向任务「${task.title}」（sessionId=${task.sessionId}）发送停止指令并排干。`
          : `停止任务失败：${cancelled.error || '未知错误'}`,
        ...(cancelled.ok ? {} : { error: cancelled.error || 'cancel-failed' }),
      }
    }

    return null
  }
}
