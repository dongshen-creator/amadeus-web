/* @local/amadeus/components/processing/session-orchestrator — Async ReAct & DSH multi-session orchestration component. */
export const name = 'amadeus-processing-session-orchestrator'

export function apply(ctx) {
  ctx.inject(['amadeus'], (child) => {
    child.effect(() => {
      const amadeus = child.amadeus
      const expiresAt = Date.now() + 365 * 24 * 60 * 60 * 1000
      const decl = {
        category: 'processing',
        componentId: 'amadeus-session-orchestrator',
        version: '1.0.0',
        capabilityId: 'cap.session.orchestrator',
        execution: 'native',
        classifications: ['session-control'],
        inputs: [
          {
            direction: 'in',
            name: 'intent',
            eventType: 'evt.session.intent',
            schema: {
              type: 'object',
              properties: {
                action: { type: 'string', maxLength: 64 },
                goalId: { type: 'string', maxLength: 128 },
                sessionId: { type: 'string', maxLength: 128 },
                reason: { type: 'string', maxLength: 256 },
              },
              required: ['action'],
              additionalProperties: true,
            },
            maxPayloadBytes: 4096,
            classification: 'session-control',
            required: true,
            purpose: 'consume',
          },
        ],
        outputs: [
          {
            direction: 'out',
            name: 'receipt',
            eventType: 'evt.session.receipt',
            schema: {
              type: 'object',
              properties: {
                ok: { type: 'boolean' },
                action: { type: 'string', maxLength: 64 },
                detail: { type: 'string', maxLength: 512 },
              },
              required: ['ok', 'action'],
              additionalProperties: true,
            },
            maxPayloadBytes: 4096,
            classification: 'session-control',
          },
        ],
        activations: ['finite', 'streaming'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 8, maxWallMs: 30000, maxTokens: 0 },
        expiresAt,
      }
      const disposeComp = amadeus.registerComponent(decl, (inputs) => {
        const intent = inputs.intent ?? {}
        if (intent.action === 'cancel_session' && typeof intent.sessionId === 'string' && typeof amadeus.cancelDshSession === 'function') {
          const res = amadeus.cancelDshSession(intent.sessionId, intent.reason || 'component-cancel')
          return { receipt: { ok: Boolean(res.ok), action: 'cancel_session', detail: JSON.stringify(res.receipts || []) } }
        }
        return { receipt: { ok: true, action: String(intent.action || 'noop'), detail: 'acknowledged' } }
      })
      return () => {
        disposeComp()
      }
    })
  })
}
