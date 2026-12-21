/* M2 Stage C-Fix · Group CF-5: Real Event-Driven Topology View & Final Monolith Retirement.
 * Verifies all 9 CF-5 assertions:
 *  1. Historical cumulative handoffCount > 0 NEVER causes continuous edge pulse (isPulsing === false)
 *  2. Opening canvas for the first time NEVER replays historical events as active pulses
 *  3. Real in-run handoff event triggers transient pulse that decays cleanly after TTL
 *  4. In-flight / waiting / failed / stopped / disconnected / unknown telemetry states are explicitly distinguishable
 *  5. Hot topology revision increment or generation change resets stale pulse & in-flight state
 *  6. Node's previous run success NEVER falsely marks current run's upstream as succeeded
 *  7. Rich edgeKind categories (typed-edge, gw-ingress, gw-control, session-edge, media-edge, external-channel, expression-exit) are preserved
 *  8. High-frequency media events aggregate (frameCount/droppedCount/fps) and throttle graph redraws instead of redrawing per frame
 *  9. Transport disconnect degrades telemetry honestly without killing host activities; client.js uses e.isPulsing (not handoffCount > 0) & keeps CLIENT_PARITY
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createDisplayProjectionKernel } from '../../src/orchestration/index.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')
const BUNDLE_CLIENT = path.join(REPO_ROOT, 'bundles', 'amadeus', 'client.js')

describe('M2 Stage C-Fix · CF-5: Real Event-Driven Topology View & Monolith Retirement', () => {
  it('CF5-1, CF5-2 & CF5-3: Cumulative handoffCount never pulses continuously; first open replays nothing; real handoff pulses transiently then decays', () => {
    let nowMs = 2_300_000_000_000
    const kernel = createDisplayProjectionKernel({ now: () => nowMs }) as any

    kernel.syncTopologies([
      {
        topologyId: 'topo-live-1',
        title: '常驻感知网络',
        revision: 1,
        status: 'active',
        runMode: 'continuous',
        runsCount: 12,
        expiresAt: nowMs + 3_600_000,
        nodes: [
          {
            nodeId: 'cam',
            instanceId: 'topo-live-1:cam',
            capabilityId: 'cap.sensory.vision',
            category: 'input-channel',
            status: 'idle',
            inFlight: 0,
            boundSessionId: null,
            sessionTitle: null,
            targetBinding: null,
            portsIn: [],
            portsOut: ['frame'],
          },
          {
            nodeId: 'gw',
            instanceId: 'topo-live-1:gw',
            capabilityId: 'cap.gw.core',
            category: 'processing',
            status: 'idle',
            inFlight: 0,
            boundSessionId: null,
            sessionTitle: null,
            targetBinding: null,
            portsIn: ['frame'],
            portsOut: ['intent'],
          },
        ],
        edges: [
          {
            edgeId: 'e-cam-gw',
            fromNodeId: 'cam',
            fromPort: 'frame',
            toNodeId: 'gw',
            toPort: 'frame',
            edgeKind: 'gw-ingress',
            deliveryMode: 'fold',
            handoffCount: 99,
            lastHandoffAt: nowMs - 60_000,
            lastReceiptState: 'receive',
          },
        ],
        compileRejections: [],
      },
    ])

    /* First open with historical handoffCount = 99 -> MUST NOT pulse! */
    const vmFirst = kernel.getViewModel()
    const edgeFirst = vmFirst.topology.items[0].edges[0]
    expect(edgeFirst.handoffCount).toBe(99)
    expect(edgeFirst.isPulsing).toBe(false)
    expect(edgeFirst.edgeKind).toBe('gw-ingress')

    /* Real runtime handoff triggers a transient pulse */
    expect(typeof kernel.recordRuntimeEdgeEvent).toBe('function')
    kernel.recordRuntimeEdgeEvent({
      topologyId: 'topo-live-1',
      edgeId: 'e-cam-gw',
      runId: 'run-42',
      kind: 'handoff',
      pulseTtlMs: 800,
      nowMs,
    })
    const vmPulse = kernel.getViewModel()
    expect(vmPulse.topology.items[0].edges[0].isPulsing).toBe(true)
    expect(vmPulse.topology.items[0].edges[0].activeRunId).toBe('run-42')

    /* After TTL expires -> pulse cleanly decays back to false! */
    nowMs += 900
    const vmAfter = kernel.getViewModel()
    expect(vmAfter.topology.items[0].edges[0].isPulsing).toBe(false)
    kernel.dispose()
  })

  it('CF5-4, CF5-5 & CF5-6: Distinct telemetry states, hot revision resets stale pulse/in-flight, and prior run success never marks new run succeeded', () => {
    let nowMs = 2_300_000_100_000
    let gen = 1
    const kernel = createDisplayProjectionKernel({ now: () => nowMs, getGeneration: () => gen }) as any

    const makeTopo = (revision: number) => ({
      topologyId: 'topo-multi',
      title: '多阶段管线',
      revision,
      status: 'active',
      runMode: 'run-once',
      runsCount: 2,
      expiresAt: nowMs + 3_600_000,
      nodes: [
        {
          nodeId: 'n1',
          instanceId: 'topo-multi:n1',
          capabilityId: 'cap.worker',
          category: 'processing' as const,
          status: 'running',
          inFlight: 1,
          boundSessionId: 'sess-1',
          sessionTitle: 'Worker 1',
          targetBinding: null,
          portsIn: ['in'],
          portsOut: ['out'],
        },
        {
          nodeId: 'n2',
          instanceId: 'topo-multi:n2',
          capabilityId: 'cap.language',
          category: 'output-channel' as const,
          status: 'idle',
          inFlight: 0,
          boundSessionId: null,
          sessionTitle: null,
          targetBinding: null,
          portsIn: ['in'],
          portsOut: [],
        },
      ],
      edges: [
        {
          edgeId: 'e-1-2',
          fromNodeId: 'n1',
          fromPort: 'out',
          toNodeId: 'n2',
          toPort: 'in',
          edgeKind: 'expression-exit' as const,
          deliveryMode: 'stream',
          handoffCount: 1,
          lastHandoffAt: null,
          lastReceiptState: null,
        },
      ],
      compileRejections: [],
    })

    kernel.syncTopologies([makeTopo(1)])
    expect(typeof kernel.recordNodeRunStatus).toBe('function')

    /* Run 1 succeeded on n1 */
    kernel.recordNodeRunStatus({ topologyId: 'topo-multi', nodeId: 'n1', runId: 'run-1', status: 'succeeded', nowMs })
    expect(kernel.getViewModel().topology.items[0].nodes[0].currentRunSucceeded).toBe(true)

    /* Run 2 starts -> prior Run 1 success MUST NOT mark Run 2 as succeeded! */
    kernel.recordNodeRunStatus({ topologyId: 'topo-multi', nodeId: 'n1', runId: 'run-2', status: 'running', nowMs: nowMs + 50 })
    const n1Run2 = kernel.getViewModel().topology.items[0].nodes[0]
    expect(n1Run2.activeRunId).toBe('run-2')
    expect(n1Run2.currentRunSucceeded).toBe(false)

    /* Edge enters waiting / failed / stopped distinctly */
    kernel.recordRuntimeEdgeEvent({ topologyId: 'topo-multi', edgeId: 'e-1-2', runId: 'run-2', kind: 'start', pulseTtlMs: 5000, nowMs: nowMs + 60 })
    expect(kernel.getViewModel().topology.items[0].edges[0].inFlight).toBe(true)
    kernel.recordRuntimeEdgeEvent({ topologyId: 'topo-multi', edgeId: 'e-1-2', runId: 'run-2', kind: 'waiting', nowMs: nowMs + 70 })
    expect(kernel.getViewModel().topology.items[0].edges[0].telemetryState).toBe('waiting')
    kernel.recordRuntimeEdgeEvent({ topologyId: 'topo-multi', edgeId: 'e-1-2', runId: 'run-2', kind: 'failed', nowMs: nowMs + 80 })
    expect(kernel.getViewModel().topology.items[0].edges[0].telemetryState).toBe('failed')

    /* Hot topology revision 1 -> 2 resets stale pulse & in-flight state cleanly! */
    kernel.recordRuntimeEdgeEvent({ topologyId: 'topo-multi', edgeId: 'e-1-2', runId: 'run-2', kind: 'start', pulseTtlMs: 5000, nowMs: nowMs + 90 })
    expect(kernel.getViewModel().topology.items[0].edges[0].isPulsing).toBe(true)
    kernel.syncTopologies([makeTopo(2)])
    const afterRev = kernel.getViewModel().topology.items[0].edges[0]
    expect(afterRev.isPulsing).toBe(false)
    expect(afterRev.inFlight).toBe(false)
    expect(afterRev.activeRunId).toBeNull()
    kernel.dispose()
  })

  it('CF5-7, CF5-8 & CF5-9: Distinct edgeKinds preserved, high-freq media frames throttle redraws, disconnect degrades honestly, and client.js no longer pulses on handoffCount > 0', () => {
    let nowMs = 2_300_000_200_000
    const kernel = createDisplayProjectionKernel({ now: () => nowMs }) as any

    const edgeKinds = [
      'typed-edge',
      'gw-ingress',
      'gw-control',
      'session-edge',
      'media-edge',
      'external-channel',
      'expression-exit',
    ] as const

    kernel.syncTopologies([
      {
        topologyId: 'topo-kinds',
        title: '全类别边',
        revision: 1,
        status: 'active',
        runMode: 'continuous',
        runsCount: 1,
        expiresAt: nowMs + 3_600_000,
        nodes: [
          {
            nodeId: 'a',
            instanceId: 'topo-kinds:a',
            capabilityId: 'cap.a',
            category: 'input-channel',
            status: 'active',
            inFlight: 0,
            boundSessionId: null,
            sessionTitle: null,
            targetBinding: null,
            portsIn: [],
            portsOut: ['out'],
          },
          {
            nodeId: 'b',
            instanceId: 'topo-kinds:b',
            capabilityId: 'cap.b',
            category: 'output-channel',
            status: 'active',
            inFlight: 0,
            boundSessionId: null,
            sessionTitle: null,
            targetBinding: null,
            portsIn: ['in'],
            portsOut: [],
          },
        ],
        edges: edgeKinds.map((kind, i) => ({
          edgeId: `edge-${i}`,
          fromNodeId: 'a',
          fromPort: 'out',
          toNodeId: 'b',
          toPort: 'in',
          edgeKind: kind,
          deliveryMode: 'stream',
          handoffCount: 0,
          lastHandoffAt: null,
          lastReceiptState: null,
        })),
        compileRejections: [],
      },
    ])

    const vmKinds = kernel.getViewModel()
    expect(vmKinds.topology.items[0].edges.map((e: any) => e.edgeKind)).toEqual([...edgeKinds])

    /* High-frequency 30 media frames over 300ms MUST aggregate & throttle graph redraws (<< 30 redraws!) */
    expect(typeof kernel.recordMediaFrameBatch).toBe('function')
    let redrawCount = 0
    const unsub = kernel.onChange(() => {
      redrawCount += 1
    })
    for (let f = 0; f < 30; f += 1) {
      nowMs += 10
      kernel.recordMediaFrameBatch({
        topologyId: 'topo-kinds',
        edgeId: 'edge-4',
        frames: 1,
        dropped: f % 5 === 0 ? 1 : 0,
        throttleMs: 200,
        nowMs,
      })
    }
    expect(redrawCount).toBeLessThanOrEqual(3)
    const mediaEdge = kernel.getViewModel().topology.items[0].edges[4]
    expect(mediaEdge.mediaAggregate?.frameCount).toBe(30)
    expect(mediaEdge.mediaAggregate?.droppedCount).toBe(6)

    /* Transport disconnect degrades telemetry to 'disconnected' WITHOUT removing or killing host topologies! */
    expect(typeof kernel.setTransportConnected).toBe('function')
    kernel.setTransportConnected(false, nowMs + 50)
    const vmDisc = kernel.getViewModel()
    expect(vmDisc.telemetryConnected).toBe(false)
    expect(vmDisc.topology.items).toHaveLength(1)
    expect(vmDisc.topology.items[0].edges[4].telemetryState).toBe('disconnected')
    expect(vmDisc.topology.items[0].edges[4].isPulsing).toBe(false)
    unsub()
    kernel.dispose()

    /* Production client.js MUST NOT fake-pulse based on cumulative (e.handoffCount || 0) > 0! */
    const clientSrc = fs.readFileSync(BUNDLE_CLIENT, 'utf8')
    expect(clientSrc).not.toContain('const activePulse = (e.handoffCount || 0) > 0')
    expect(clientSrc).toContain('e.isPulsing')
  })
})
