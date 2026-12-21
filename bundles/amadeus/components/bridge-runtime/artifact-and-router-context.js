/* Phase C2 (Rv-5): Modular Artifact Handle Reader, Negotiated Router Input Builder & Default Speech Prompt Builder
 * Extracted from studio-bridge.js to eliminate monolith business logic while keeping core-plugin.ts thin. */

export function buildDefaultSpeechPrompt({
  workspaceFrame,
  allowedClassifications,
  personaName,
  personaStyle,
  directive,
  transcriptText,
}) {
  const allowed = new Set(allowedClassifications)
  const intents = (workspaceFrame?.intents ?? []).filter((i) => i.status === 'active').map((i) => i.goal)
  const focusSummaries = (workspaceFrame?.focus ?? [])
    .filter((f) => allowed.has(f.classification))
    .map((f) => `[${f.provenance.kind}] ${f.payloadSummary}`)
  const factSummaries = (workspaceFrame?.situation ?? [])
    .filter((s) => s.status === 'active' && allowed.has(s.classification))
    .map((s) => `[${s.provenance.kind}] ${s.provenance.summary}`)
  const lines = [
    `Persona: ${personaName} (${personaStyle})`,
    'Rules: Speak only from the authorized projection below. Do not claim tools or grants.',
  ]
  if (intents.length > 0) lines.push(`Active Intents: ${intents.join(' | ')}`)
  if (focusSummaries.length > 0) lines.push(`Authorized Focus: ${focusSummaries.join(' ; ')}`)
  if (factSummaries.length > 0) lines.push(`Authorized Situation: ${factSummaries.join(' ; ')}`)
  if (directive) lines.push(`Speech Directive: ${directive}`)
  if (transcriptText) lines.push(`User Utterance: ${transcriptText}`)
  return lines.join('\n')
}

export function createArtifactHandleReader(deps) {
  const {
    amadeus,
    syncArtifactBudgetSession,
    findVisualBufferFrameForHandleOrAlias,
    readVisualBufferFrame,
    isLocalTrustedDomain,
    getLastLlmConfig,
    getPersistedSettings,
    getNativeRouter,
    pickStickyOrConfiguredRouterModel,
    getCachedDshModelsForRouter,
    setCachedDshModelsForRouter,
    modelSupportsImageModality,
    getSessionArtifactImageReadsUsed,
    incrementSessionArtifactImageReadsUsed,
  } = deps

  return async function readNegotiatedArtifactHandle(handleId, requestedRep, callerTrustDomain = 'local-foreground') {
    const cleanId = String(handleId || '').trim()
    if (!cleanId) return { ok: false, error: 'missing-handle-id' }
    if (typeof amadeus.readArtifactHandle !== 'function') {
      return { ok: false, error: 'workspace-artifact-handles-unavailable' }
    }
    syncArtifactBudgetSession()
    const handles = typeof amadeus.listArtifactHandles === 'function' ? amadeus.listArtifactHandles() : []
    const fallbackFrame = findVisualBufferFrameForHandleOrAlias(cleanId)
    const lowerId = cleanId.toLowerCase()
    const isLatestAlias = lowerId.startsWith('latest:')
    let meta = handles.find((h) => h && h.handleId === cleanId) || null
    if (!meta && isLatestAlias) {
      const wantChan = lowerId.slice('latest:'.length).trim()
      const normChan = wantChan === 'video' || wantChan === 'cam' ? 'camera' : wantChan === 'file' ? 'upload' : wantChan
      const matching = handles.filter((h) => {
        const tb = h?.targetBinding && typeof h.targetBinding === 'object' ? h.targetBinding : {}
        const ch = String(tb.channel || tb.source || h?.modality || '').toLowerCase()
        const normCh = ch === 'video' || ch === 'cam' ? 'camera' : ch === 'file' ? 'upload' : ch === 'window' || ch === 'region' ? 'screen' : ch
        return normCh === normChan
      })
      matching.sort((a, b) => (b.capturedAt || 0) - (a.capturedAt || 0))
      meta = matching[0] || null
    }
    const effectiveHandleId = meta?.handleId || fallbackFrame?.handleId || cleanId
    const modality = meta?.modality || (fallbackFrame ? 'image' : 'file')
    const effReqRep = requestedRep || (modality === 'image' ? 'compressed' : 'derived')

    const fetchArtifactPayload = async (rep) => {
      const wsRes = await amadeus.readArtifactHandle(isLatestAlias ? cleanId : effectiveHandleId, rep, undefined, callerTrustDomain)
      if (wsRes && wsRes.ok) return wsRes
      const errText = String(wsRes?.error || '')
      const isPermissionDenied =
        wsRes?.code === 'unauthorized' ||
        wsRes?.code === 'secret-prohibited' ||
        /unauthorized|trust-domain-denied|forbidden|secret-prohibited|permission/i.test(errText)
      if (isPermissionDenied) return wsRes
      if (fallbackFrame && isLocalTrustedDomain(callerTrustDomain)) {
        return readVisualBufferFrame(fallbackFrame, rep)
      }
      if (fallbackFrame && !isLocalTrustedDomain(callerTrustDomain)) {
        return {
          ok: false,
          code: 'unauthorized',
          handleId: effectiveHandleId,
          error: `unauthorized:trust-domain-denied:${String(callerTrustDomain)}->local-private`,
        }
      }
      return wsRes
    }

    if (modality === 'image' && effReqRep !== 'derived') {
      const lastLlmConfig = getLastLlmConfig()
      const persistedSettings = getPersistedSettings()
      const nativeRouter = getNativeRouter()
      const configuredRef =
        lastLlmConfig?.dshProvider && lastLlmConfig?.dshModel
          ? { provider: lastLlmConfig.dshProvider, model: lastLlmConfig.dshModel }
          : persistedSettings.dshProvider && persistedSettings.dshModel
            ? { provider: persistedSettings.dshProvider, model: persistedSettings.dshModel }
            : null
      let activeModelRef = null
      try {
        activeModelRef = nativeRouter?.getCurrentModel?.() || pickStickyOrConfiguredRouterModel(configuredRef, [])
      } catch {
        activeModelRef = configuredRef
      }
      let cached = getCachedDshModelsForRouter()
      let effModels = Array.isArray(cached) && cached.length > 0 ? cached : []
      if (effModels.length === 0 && typeof amadeus.listDshModels === 'function') {
        effModels = await Promise.race([
          amadeus.listDshModels().catch(() => []),
          new Promise((r) => setTimeout(() => r([]), 300)),
        ])
        if (effModels.length > 0) setCachedDshModelsForRouter(effModels)
      }
      const unlimitedImages = Boolean(persistedSettings.contextImagesUnlimited)
      const budgetMax = Math.max(1, Math.min(200, Number(persistedSettings.contextMaxImages) || 10))
      const canModelSeeImages = modelSupportsImageModality(activeModelRef, effModels)
      if (!canModelSeeImages) {
        const derived = await fetchArtifactPayload('derived')
        return {
          ...derived,
          ok: Boolean(derived?.ok),
          handleId: effectiveHandleId,
          modality,
          representationUsed: 'derived',
          degraded: true,
          downgradeReason: 'model-no-image-modality',
          activeModel: activeModelRef,
          budgetUsed: getSessionArtifactImageReadsUsed(),
          budgetMax: unlimitedImages ? null : budgetMax,
          persistInUserHistory: false,
        }
      }
      if (!unlimitedImages && getSessionArtifactImageReadsUsed() >= budgetMax) {
        const derived = await fetchArtifactPayload('derived')
        return {
          ...derived,
          ok: Boolean(derived?.ok),
          handleId: effectiveHandleId,
          modality,
          representationUsed: 'derived',
          degraded: true,
          downgradeReason: 'context-image-budget-exhausted',
          activeModel: activeModelRef,
          budgetUsed: getSessionArtifactImageReadsUsed(),
          budgetMax,
          persistInUserHistory: false,
        }
      }
      const repToRead = effReqRep === 'raw' ? 'raw' : 'compressed'
      const rawOut = await fetchArtifactPayload(repToRead)
      if (!rawOut?.ok) return rawOut
      const nextUsed = incrementSessionArtifactImageReadsUsed()
      let admittedAttachment = null
      if (rawOut.dataBase64 && typeof amadeus.admitImageAttachment === 'function') {
        const adm = await amadeus
          .admitImageAttachment({
            dataBase64: rawOut.dataBase64,
            mediaType: rawOut.mimeType || meta?.mimeType || fallbackFrame?.mimeType || 'image/jpeg',
            name: `${effectiveHandleId}-${repToRead}.jpg`,
          })
          .catch(() => null)
        if (adm?.ok && adm.attachment) admittedAttachment = adm.attachment
      }
      return {
        ...rawOut,
        handleId: effectiveHandleId,
        modality,
        representationUsed: repToRead,
        degraded: false,
        activeModel: activeModelRef,
        budgetUsed: nextUsed,
        budgetMax: unlimitedImages ? null : budgetMax,
        persistInUserHistory: false,
        ...(admittedAttachment ? { attachment: admittedAttachment } : {}),
      }
    }

    const out = await fetchArtifactPayload(effReqRep)
    return {
      ...out,
      handleId: effectiveHandleId,
      modality,
      representationUsed: effReqRep,
      degraded: false,
      persistInUserHistory: false,
    }
  }
}

export function createNegotiatedNativeRouterInputBuilder(deps) {
  const {
    amadeus,
    syncArtifactBudgetSession,
    getPersistedSettings,
    modelSupportsImageModality,
    getSessionInlineImageBudgetUsed,
    incrementSessionInlineImageBudgetUsed,
  } = deps

  return async function buildNegotiatedNativeRouterInput(
    baseText,
    pickedFrames = [],
    activeModelRef = null,
    availableModels = [],
    opts = {},
  ) {
    const frames = Array.isArray(pickedFrames) ? pickedFrames.filter(Boolean) : []
    if (frames.length === 0) return baseText
    syncArtifactBudgetSession()
    const allowInlineMedia = opts && opts.allowInlineMedia === true
    const handleHints = []
    const contentParts = []

    if (allowInlineMedia) {
      let effModels = Array.isArray(availableModels) ? availableModels : []
      if (effModels.length === 0 && typeof amadeus.listDshModels === 'function') {
        effModels = await Promise.race([
          amadeus.listDshModels().catch(() => []),
          new Promise((r) => setTimeout(() => r([]), 300)),
        ])
      }
      const persistedSettings = getPersistedSettings()
      const unlimitedImages = Boolean(persistedSettings.contextImagesUnlimited)
      const budgetMax = Math.max(1, Math.min(200, Number(persistedSettings.contextMaxImages) || 10))
      const canSendImages = modelSupportsImageModality(activeModelRef, effModels)
      for (const frame of frames) {
        const withinBudget = unlimitedImages || getSessionInlineImageBudgetUsed() < budgetMax
        if (canSendImages && withinBudget && typeof amadeus.admitImageAttachment === 'function') {
          const rawUrl = frame.fastImageDataUrl || frame.imageDataUrl || ''
          const commaIdx = rawUrl.indexOf(',')
          const b64 = commaIdx >= 0 ? rawUrl.slice(commaIdx + 1) : rawUrl
          if (b64) {
            const admitted = await amadeus
              .admitImageAttachment({
                dataBase64: b64,
                mediaType: frame.mimeType || 'image/jpeg',
                name: `${frame.source || 'vision'}-${frame.handleId || frame.capturedAt}.jpg`,
              })
              .catch(() => ({ ok: false }))
            if (admitted && admitted.ok && admitted.attachment) {
              incrementSessionInlineImageBudgetUsed()
              contentParts.push({ type: 'image', attachment: admitted.attachment })
            }
          }
        }
        const stableAlias = frame.source === 'screen' ? 'latest:screen' : frame.source === 'upload' ? 'latest:upload' : 'latest:camera'
        const advertisedId = frame.workspaceHandleRegistered === false ? stableAlias : (frame.handleId || stableAlias)
        handleHints.push(
          `artifactHandle handleId=${advertisedId} alias=${stableAlias} modality=image source=${frame.source || 'screen'} capturedAt=${frame.capturedAt || Date.now()} availableRepresentations=raw,compressed,derived summary=${String(frame.summary || frame.label || '画面帧').slice(0, 120)}`,
        )
      }
    } else {
      for (const frame of frames) {
        const stableAlias = frame.source === 'screen' ? 'latest:screen' : frame.source === 'upload' ? 'latest:upload' : 'latest:camera'
        const advertisedId = frame.workspaceHandleRegistered === false ? stableAlias : (frame.handleId || stableAlias)
        handleHints.push(
          `artifactHandle handleId=${advertisedId} alias=${stableAlias} modality=image source=${frame.source || 'screen'} capturedAt=${frame.capturedAt || Date.now()} availableRepresentations=raw,compressed,derived summary=${String(frame.summary || frame.label || '画面帧').slice(0, 120)}`,
        )
      }
    }

    const textWithHandles =
      handleHints.length > 0
        ? `${baseText}\n\n[活跃多模态句柄（严禁自动塞原图；如需查看画面请按需调用 workspace_read_artifact(handleId, representation?)）]\n${handleHints.join('\n')}`
        : baseText
    if (contentParts.length === 0) return textWithHandles
    return { text: textWithHandles, contentParts }
  }
}
