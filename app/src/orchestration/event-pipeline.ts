/* Problem-agnostic monotonic-seq bounded event pipeline with cursor-gap detection and optional JSONL persistence. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface EventPipelineEntry<TPayload = unknown> {
  readonly seq: number
  readonly eventName: string
  readonly payload: TPayload
  readonly timestampMs: number
}

export interface EventPipelineReplayResult<TPayload = unknown> {
  readonly cursorGap: boolean
  readonly earliestSeq: number
  readonly latestSeq: number
  readonly events: readonly EventPipelineEntry<TPayload>[]
}

export interface EventPipelineOptions {
  readonly maxEvents?: number
  readonly filePath?: string
  readonly now?: () => number
}

export interface EventPipeline {
  publish<TPayload = unknown>(eventName: string, payload: TPayload): EventPipelineEntry<TPayload>
  replaySince<TPayload = unknown>(sinceSeq: number): EventPipelineReplayResult<TPayload>
  latestSeq(): number
  earliestSeq(): number
  size(): number
  subscribe(listener: (entry: EventPipelineEntry) => void): () => void
  dispose(): void
}

const DEFAULT_MAX_EVENTS = 500
const MIN_MAX_EVENTS = 1
const MAX_MAX_EVENTS = 10_000

const clampMaxEvents = (raw?: number): number => {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_MAX_EVENTS
  return Math.max(MIN_MAX_EVENTS, Math.min(MAX_MAX_EVENTS, Math.floor(raw)))
}

export function createEventPipeline(options: EventPipelineOptions = {}): EventPipeline {
  const maxEvents = clampMaxEvents(options.maxEvents)
  const filePath = typeof options.filePath === 'string' && options.filePath.trim() ? options.filePath.trim() : null
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  const ring: EventPipelineEntry[] = []
  const listeners = new Set<(entry: EventPipelineEntry) => void>()
  let seqCounter = 0
  let persistedLineCount = 0
  let disposed = false

  const compactFile = (): void => {
    if (!filePath) return
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      const content = ring.map((e) => JSON.stringify(e)).join('\n') + (ring.length > 0 ? '\n' : '')
      const tmp = `${filePath}.tmp-${process.pid}-${now()}`
      writeFileSync(tmp, content, 'utf8')
      renameSync(tmp, filePath)
      persistedLineCount = ring.length
    } catch {
      /* non-fatal persistence error */
    }
  }

  const loadFromDisk = (): void => {
    if (!filePath || !existsSync(filePath)) return
    try {
      const raw = readFileSync(filePath, 'utf8')
      const lines = raw.split(/\r?\n/)
      let validLines = 0
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed = JSON.parse(trimmed) as Partial<EventPipelineEntry>
          if (
            typeof parsed.seq === 'number' &&
            Number.isInteger(parsed.seq) &&
            parsed.seq > 0 &&
            typeof parsed.eventName === 'string' &&
            parsed.eventName.length > 0
          ) {
            const entry: EventPipelineEntry = Object.freeze({
              seq: parsed.seq,
              eventName: parsed.eventName,
              payload: parsed.payload,
              timestampMs: typeof parsed.timestampMs === 'number' && Number.isFinite(parsed.timestampMs) ? parsed.timestampMs : now(),
            })
            if (entry.seq > seqCounter) seqCounter = entry.seq
            ring.push(entry)
            validLines += 1
          }
        } catch {
          /* skip corrupted partial line */
        }
      }
      if (ring.length > maxEvents) {
        ring.splice(0, ring.length - maxEvents)
      }
      persistedLineCount = validLines
      if (persistedLineCount > maxEvents * 2) {
        compactFile()
      }
    } catch {
      /* non-fatal startup read error */
    }
  }

  loadFromDisk()

  const persistEntry = (entry: EventPipelineEntry): void => {
    if (!filePath) return
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      appendFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8')
      persistedLineCount += 1
      if (persistedLineCount > maxEvents * 2) {
        compactFile()
      }
    } catch {
      /* non-fatal persistence write error */
    }
  }

  return {
    publish<TPayload = unknown>(eventName: string, payload: TPayload): EventPipelineEntry<TPayload> {
      const name = String(eventName || 'message').trim() || 'message'
      seqCounter += 1
      const entry: EventPipelineEntry<TPayload> = Object.freeze({
        seq: seqCounter,
        eventName: name,
        payload,
        timestampMs: now(),
      })
      ring.push(entry)
      while (ring.length > maxEvents) {
        ring.shift()
      }
      if (!disposed) {
        persistEntry(entry)
        for (const fn of [...listeners]) {
          try {
            fn(entry)
          } catch {
            /* isolate subscriber failure */
          }
        }
      }
      return entry
    },

    replaySince<TPayload = unknown>(sinceSeq: number): EventPipelineReplayResult<TPayload> {
      const normalized = typeof sinceSeq === 'number' && Number.isFinite(sinceSeq) && sinceSeq > 0 ? Math.floor(sinceSeq) : 0
      const latest = seqCounter
      const first = ring[0]
      const earliest = first ? first.seq : latest

      if (latest === 0) {
        return Object.freeze({ cursorGap: false, earliestSeq: 0, latestSeq: 0, events: Object.freeze([]) })
      }
      if (normalized >= latest) {
        return Object.freeze({ cursorGap: false, earliestSeq: earliest, latestSeq: latest, events: Object.freeze([]) })
      }
      if (ring.length === 0 || normalized < earliest - 1) {
        return Object.freeze({ cursorGap: true, earliestSeq: earliest, latestSeq: latest, events: Object.freeze([]) })
      }
      const events = ring.filter((e) => e.seq > normalized) as EventPipelineEntry<TPayload>[]
      return Object.freeze({
        cursorGap: false,
        earliestSeq: earliest,
        latestSeq: latest,
        events: Object.freeze(events),
      })
    },

    latestSeq(): number {
      return seqCounter
    },

    earliestSeq(): number {
      return ring[0]?.seq ?? seqCounter
    },

    size(): number {
      return ring.length
    },

    subscribe(listener: (entry: EventPipelineEntry) => void): () => void {
      if (disposed || typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    dispose(): void {
      disposed = true
      listeners.clear()
    },
  }
}
