/* Real Cordis Context integration tests for AmadeusOrchestrationService: plugin registration, dual-goal assembly, and effect disposal. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'
import type { ComponentDecl, GrantSnapshot, Schema } from '../../src/orchestration/index.ts'

const textSchema: Schema = { type: 'string', maxLength: 512 }

const makeTextPlugin = (ctx: Context): void => {
  ctx.inject(['amadeus'], (child) => {
    child.effect(() => {
      const amadeus = child.amadeus
      const d0 = amadeus.registerSource({
        sourceId: 'src.local-text',
        version: '1.0.0',
        eventType: 'evt.text.in',
        schema: textSchema,
        classification: 'local-text',
        maxPayloadBytes: 1024,
        expiresAt: Date.now() + 60_000,
        delivery: { kind: 'event' },
      })
      const makePort = (direction: 'in' | 'out', name: string, eventType: string) =>
        direction === 'in'
          ? {
              direction: 'in' as const,
              name,
              eventType,
              schema: textSchema,
              maxPayloadBytes: 1024,
              classification: 'local-text',
              required: true,
              purpose: 'consume' as const,
            }
          : {
              direction: 'out' as const,
              name,
              eventType,
              schema: textSchema,
              maxPayloadBytes: 1024,
              classification: 'local-text',
            }

      const inputDecl: ComponentDecl = {
        category: 'input-channel',
        componentId: 'local-text-in',
        version: '1.0.0',
        capabilityId: 'cap.local.text.in',
        sourceId: 'src.local-text',
        classifications: ['local-text'],
        inputs: [],
        outputs: [makePort('out', 'raw', 'evt.text.in') as Extract<ReturnType<typeof makePort>, { direction: 'out' }>],
        activations: ['finite'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
        expiresAt: Date.now() + 60_000,
      }
      const counterDecl: ComponentDecl = {
        category: 'processing',
        componentId: 'color-counter',
        version: '1.0.0',
        capabilityId: 'cap.local.count',
        execution: 'native',
        classifications: ['local-text'],
        inputs: [makePort('in', 'text', 'evt.text.in') as Extract<ReturnType<typeof makePort>, { direction: 'in' }>],
        outputs: [makePort('out', 'result', 'evt.text.counted') as Extract<ReturnType<typeof makePort>, { direction: 'out' }>],
        activations: ['finite'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
        expiresAt: Date.now() + 60_000,
      }
      const dedupDecl: ComponentDecl = {
        category: 'processing',
        componentId: 'dedup-ordered',
        version: '1.0.0',
        capabilityId: 'cap.local.dedup',
        execution: 'native',
        classifications: ['local-text'],
        inputs: [makePort('in', 'text', 'evt.text.in') as Extract<ReturnType<typeof makePort>, { direction: 'in' }>],
        outputs: [makePort('out', 'result', 'evt.text.deduped') as Extract<ReturnType<typeof makePort>, { direction: 'out' }>],
        activations: ['finite'],
        control: { context: true, receipt: true, cancel: true, quiescent: true },
        budget: { maxSteps: 4, maxWallMs: 5000, maxTokens: 0 },
        expiresAt: Date.now() + 60_000,
      }

      let sampleInput = 'red, red, blue'
      const d1 = amadeus.registerComponent(inputDecl, () => ({ raw: sampleInput }))
      const d2 = amadeus.registerComponent(counterDecl, (inputs) => {
        const items = String(inputs['text'] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
        const counts = new Map<string, number>()
        for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1)
        return { result: [...counts.entries()].map(([k, v]) => `${k}: ${v}`).join(', ') }
      })
      const d3 = amadeus.registerComponent(dedupDecl, (inputs) => {
        const items = String(inputs['text'] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
        return { result: [...new Set(items)].join(', ') }
      })
      void (sampleInput = 'red, red, blue')
      return () => {
        d3()
        d2()
        d1()
        d0()
      }
    })
  })
}

it('HS01 mounts AmadeusOrchestrationService on real Cordis Context, dynamically executes dual goals, and cleans up on plugin dispose', async () => {
  const root = new Context()
  const serviceFiber = root.plugin(AmadeusOrchestrationService, { principalId: 'user-1', personaId: 'amadeus' })
  const pluginFork = root.plugin(makeTextPlugin)
  await serviceFiber
  await pluginFork

  try {
    expect(root.amadeus.registeredComponentCount()).toBe(3)
    const now = Date.now()
    const grants: GrantSnapshot = {
      principalId: 'user-1',
      revision: 1,
      expiresAt: now + 60_000,
      capabilityRefs: [
        { id: 'cap.local.text.in', version: '1.0.0' },
        { id: 'cap.local.count', version: '1.0.0' },
        { id: 'cap.local.dedup', version: '1.0.0' },
      ],
      sourceIds: ['src.local-text'],
      pipelineIds: ['pipe.count', 'pipe.dedup'],
      networkIds: [],
      outputScopes: [],
    }

    const r1 = await root.amadeus.assembleAndExecute(
      {
        goalId: 'goal-count',
        targetPipelineId: 'pipe.count',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.text.in',
        requiredOutputEventType: 'evt.text.counted',
        createdBy: 'user',
      },
      { runId: 'run-c1', lineageId: 'lin-c1', grants, classificationIds: ['local-text'], nowMs: now },
    )
    expect(r1.assembled.ok).toBe(true)
    expect(r1.runState?.status).toBe('succeeded')
    expect(Object.values(r1.outputs ?? {}).some((o) => o['result'] === 'red: 2, blue: 1')).toBe(true)

    const r2 = await root.amadeus.assembleAndExecute(
      {
        goalId: 'goal-dedup',
        targetPipelineId: 'pipe.dedup',
        targetVersion: '1.0.0',
        requiredInputEventType: 'evt.text.in',
        requiredOutputEventType: 'evt.text.deduped',
        createdBy: 'user',
      },
      { runId: 'run-d1', lineageId: 'lin-d1', grants, classificationIds: ['local-text'], nowMs: now },
    )
    expect(r2.assembled.ok).toBe(true)
    expect(r2.runState?.status).toBe('succeeded')
    expect(Object.values(r2.outputs ?? {}).some((o) => o['result'] === 'red, blue')).toBe(true)

    /* Unloading the external plugin via Cordis fiber automatically unregisters all 3 components. */
    await pluginFork.dispose()
    expect(root.amadeus.registeredComponentCount()).toBe(0)

    /* Without dsh llm mounted, invokeDshModel honestly returns unsupported. */
    const modelRes = await root.amadeus.invokeDshModel({ provider: 'none', model: 'none', userText: 'hi' })
    expect(modelRes.ok).toBe(false)
    if (!modelRes.ok) expect(modelRes.code).toBe('unsupported')
  } finally {
    await root.fiber.dispose()
  }
})
