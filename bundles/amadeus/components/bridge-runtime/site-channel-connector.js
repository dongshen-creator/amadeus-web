/* Phase C2 (Rv-5): Modular Dynamic Site Channel Connector
 * Extracted from studio-bridge.js to separate channel adapter lifecycle from the HTTP/SSE transport shell. */

export function createDynamicSiteChannelConnector(deps) {
  const {
    amadeus,
    dynamicSiteChannels,
    normalizeSiteSlug,
    SITE_TRANSCRIPT_SCHEMA,
    SITE_UTTERANCE_SCHEMA,
    broadcastEvent,
    buildSanitizedState,
  } = deps

  const connect = ({ siteId, label }) => {
    const slug = normalizeSiteSlug(siteId)
    if (!slug) {
      return { ok: false, error: 'siteId 必须包含字母或数字（例如 bilibili-room / discord-lab / webchat-a）' }
    }
    if (dynamicSiteChannels.has(slug)) {
      const existing = dynamicSiteChannels.get(slug)
      return {
        ok: true,
        alreadyConnected: true,
        channel: {
          siteId: existing.siteId,
          label: existing.label,
          sourceId: existing.sourceId,
          inputCapabilityId: existing.inputCapabilityId,
          outputCapabilityId: existing.outputCapabilityId,
          audienceScope: existing.audienceScope,
          deliveries: existing.deliveries.slice(-5),
        },
      }
    }
    const expiresAt = Date.now() + 365 * 24 * 60 * 60 * 1000
    const sourceId = `src.site.${slug}`
    const inputCapabilityId = `cap.site.${slug}.in`
    const outputCapabilityId = `cap.site.${slug}.out`
    const audienceScope = `site.${slug}`
    const deliveries = []
    let pendingInbound = null

    const disposeSrc = amadeus.registerSource({
      sourceId,
      version: '1.0.0',
      eventType: 'evt.voice.transcript',
      schema: SITE_TRANSCRIPT_SCHEMA,
      classification: 'speech-transcript',
      maxPayloadBytes: 4096,
      expiresAt,
      delivery: { kind: 'event' },
    })
    const disposeIn = amadeus.registerComponent(
      {
        category: 'input-channel',
        componentId: `site-${slug}-in`,
        version: '1.0.0',
        capabilityId: inputCapabilityId,
        sourceId,
        classifications: ['speech-transcript'],
        inputs: [],
        outputs: [
          {
            direction: 'out',
            name: 'transcript',
            eventType: 'evt.voice.transcript',
            schema: SITE_TRANSCRIPT_SCHEMA,
            maxPayloadBytes: 4096,
            classification: 'speech-transcript',
          },
        ],
        activations: ['finite'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 2, maxWallMs: 2000, maxTokens: 0 },
        expiresAt,
      },
      (_inputs, exec) => {
        const msg = pendingInbound ?? { text: `来自 ${slug} 的测试消息`, emotionHint: 'neutral' }
        pendingInbound = null
        return {
          transcript: {
            text: String(msg.text || '').slice(0, 1000),
            correlationId: `${slug}-${exec.runId}`.slice(0, 120),
            generation: exec.generation,
            emotionHint: typeof msg.emotionHint === 'string' ? msg.emotionHint : 'neutral',
          },
        }
      },
    )
    const disposeOut = amadeus.registerComponent(
      {
        category: 'output-channel',
        componentId: `site-${slug}-out`,
        version: '1.0.0',
        capabilityId: outputCapabilityId,
        audienceScope,
        classifications: ['speech-utterance'],
        inputs: [
          {
            direction: 'in',
            name: 'utterance',
            eventType: 'evt.speech.utterance',
            schema: SITE_UTTERANCE_SCHEMA,
            maxPayloadBytes: 4096,
            classification: 'speech-utterance',
            required: true,
            purpose: 'consume',
          },
        ],
        outputs: [],
        activations: ['finite'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 2, maxWallMs: 2000, maxTokens: 0 },
        expiresAt,
      },
      (inputs) => {
        const utt = inputs?.utterance ?? {}
        const record = {
          siteId: slug,
          audienceScope,
          text: String(utt.text || ''),
          emotion: String(utt.emotion || 'neutral'),
          generation: Number(utt.generation ?? amadeus.currentGeneration()),
          deliveredAt: Date.now(),
        }
        deliveries.push(record)
        if (deliveries.length > 20) deliveries.shift()
        broadcastEvent('site_channel_reply', record)
        return { delivered: true, siteId: slug }
      },
    )

    const entry = {
      siteId: slug,
      label: String(label || slug).trim().slice(0, 48),
      sourceId,
      inputCapabilityId,
      outputCapabilityId,
      audienceScope,
      deliveries,
      setPendingInbound(msg) {
        pendingInbound = msg
      },
      dispose() {
        disposeOut()
        disposeIn()
        disposeSrc()
      },
    }
    dynamicSiteChannels.set(slug, entry)
    broadcastEvent('state', buildSanitizedState())
    return {
      ok: true,
      channel: {
        siteId: entry.siteId,
        label: entry.label,
        sourceId: entry.sourceId,
        inputCapabilityId: entry.inputCapabilityId,
        outputCapabilityId: entry.outputCapabilityId,
        audienceScope: entry.audienceScope,
        deliveries: [],
      },
    }
  }

  const disconnect = (siteId) => {
    const slug = normalizeSiteSlug(siteId)
    const entry = dynamicSiteChannels.get(slug)
    if (!entry) return { ok: false, error: `未找到已接入的网站通道 ${siteId}` }
    entry.dispose()
    dynamicSiteChannels.delete(slug)
    broadcastEvent('state', buildSanitizedState())
    return { ok: true, siteId: slug }
  }

  return { connect, disconnect }
}
