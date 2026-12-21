/* @local/amadeus/components/output/speaker/speaker-node.js
 * AmadeusNode 4-port wrapper for the unique speaker output-channel (M2-G1 Glue Decomposition Item #2).
 * Exposes standard 'speech-output' channel, spotlight inspect() of live playback/arbitration state,
 * and R-1 3-state receipts on pause / cancelAndDrain / modulatePolicy. */

export function createSpeakerAmadeusNode({
  nodeId = 'node.output.speaker',
  getStatus = () => ({ speaking: false }),
  onCancelAndDrain = () => {},
  onModulatePolicy = null,
} = {}) {
  let paused = false
  let currentPolicy = {}

  return {
    nodeId,
    category: 'output-channel',
    label: 'Speaker Output Channel',
    ports: Object.freeze({
      channels: Object.freeze(['speech-output']),
      inputs: Object.freeze([
        Object.freeze({
          direction: 'in',
          name: 'speechOutput',
          eventType: 'evt.channel.speech-output',
          schema: { type: 'object', additionalProperties: true },
          maxPayloadBytes: 8192,
          classification: 'speech-output',
          required: false,
          purpose: 'consume',
        }),
      ]),
      outputs: Object.freeze([]),
    }),
    inspect() {
      const now = Date.now()
      const status = typeof getStatus === 'function' ? getStatus() : {}
      return {
        ok: true,
        nodeId,
        observedAt: now,
        evidenceDepth: 'live-observation',
        cursor: status && typeof status.playedChars === 'number' ? status.playedChars : null,
        hasMore: false,
        slice: {
          paused,
          policy: { ...currentPolicy },
          ...(status && typeof status === 'object' ? status : {}),
        },
      }
    },
    async control(cmd) {
      const now = Date.now()
      const reqId = String(cmd?.requestMessageId || `sp-ctrl-${now}`)
      const action = cmd?.action
      if (action === 'cancelAndDrain' || action === 'pause') {
        if (action === 'pause') paused = true
        if (typeof onCancelAndDrain === 'function') {
          await onCancelAndDrain(cmd?.reason || action)
        }
        return {
          ok: true,
          receipts: [
            { state: 'receive', requestMessageId: reqId, participantId: nodeId, recordedAt: now, disposition: 'accepted' },
            { state: 'control-applied', requestMessageId: reqId, participantId: nodeId, recordedAt: Date.now() },
            { state: 'quiescent', requestMessageId: reqId, participantId: nodeId, recordedAt: Date.now() },
          ],
        }
      }
      if (action === 'resume' || action === 'start') {
        paused = false
        return {
          ok: true,
          receipts: [
            { state: 'receive', requestMessageId: reqId, participantId: nodeId, recordedAt: now, disposition: 'accepted' },
            { state: 'control-applied', requestMessageId: reqId, participantId: nodeId, recordedAt: Date.now() },
          ],
        }
      }
      if (action === 'modulatePolicy') {
        currentPolicy = { ...currentPolicy, ...(cmd?.policy && typeof cmd.policy === 'object' ? cmd.policy : {}) }
        if (typeof onModulatePolicy === 'function') {
          await onModulatePolicy(currentPolicy)
        }
        return {
          ok: true,
          receipts: [
            { state: 'receive', requestMessageId: reqId, participantId: nodeId, recordedAt: now, disposition: 'accepted' },
            { state: 'control-applied', requestMessageId: reqId, participantId: nodeId, recordedAt: Date.now() },
          ],
        }
      }
      return {
        ok: false,
        receipts: [
          { state: 'receive', requestMessageId: reqId, participantId: nodeId, recordedAt: now, disposition: 'unsupported', detail: `unsupported action ${String(action)}` },
        ],
        error: `unsupported:${String(action)}`,
      }
    },
  }
}
