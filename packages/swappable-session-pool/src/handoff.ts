/* Separated-state HandoffPacket builder, secret/credential guard, and byte-size validator. */
import type { BuildHandoffPacketInput, HandoffGuardResult, HandoffPacket } from './types.ts'

export const DEFAULT_MAX_HANDOFF_BYTES = 16_384

const SECRET_KEY_RE =
  /(?:^|[_-])(?:secret|password|passwd|api[_-]?key|private[_-]?key|credential|access[_-]?token|auth[_-]?token|refresh[_-]?token|bearer[_-]?token)(?:$|[_-])/i

const SECRET_VALUE_RE =
  /(?:\bsk-[a-zA-Z0-9_-]{12,}\b|\bAKIA[0-9A-Z]{16,}\b|\bgh[pousr]_[a-zA-Z0-9]{16,}\b|\bgithub_pat_[a-zA-Z0-9_]{16,}\b|\bxox[baprs]-[a-zA-Z0-9-]{10,}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{12,}|-----BEGIN [A-Z ]+PRIVATE KEY-----|(?:\b(?:password|passwd|api[_-]?key|secret|private[_-]?key|credential|access[_-]?token|auth[_-]?token|refresh[_-]?token)\s*[:=]\s*['"]?\S{4,}))/i

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

export function containsSecretMaterial(value: unknown, depth = 0, seen = new Set<unknown>()): boolean {
  if (depth > 12) return true /* fail-closed on deep nesting */
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return SECRET_VALUE_RE.test(value)
  if (typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsSecretMaterial(item, depth + 1, seen)) return true
    }
    return false
  }
  const rec = value as Record<string, unknown>
  if (rec['secret'] === true) return true
  for (const [k, v] of Object.entries(rec)) {
    if (SECRET_KEY_RE.test(k)) return true
    if (containsSecretMaterial(v, depth + 1, seen)) return true
  }
  return false
}

function normalizeStringList(items: readonly string[] | undefined, maxItems = 64): readonly string[] {
  if (!Array.isArray(items) || items.length === 0) return Object.freeze([])
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of items) {
    const clean = String(raw ?? '').trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= maxItems) break
  }
  return Object.freeze(out)
}

export function validateHandoffPacket(
  packet: HandoffPacket,
  maxBytes = DEFAULT_MAX_HANDOFF_BYTES,
): HandoffGuardResult {
  if (!packet || typeof packet !== 'object') {
    return { ok: false, code: 'invalid-input', message: 'HandoffPacket must be an object' }
  }
  if (!packet.bindingKey || typeof packet.bindingKey !== 'string' || !packet.bindingKey.trim()) {
    return { ok: false, code: 'invalid-input', message: 'HandoffPacket requires non-empty bindingKey' }
  }
  if (!Number.isInteger(packet.generation) || packet.generation < 1) {
    return { ok: false, code: 'invalid-input', message: 'HandoffPacket requires positive integer generation' }
  }
  if (containsSecretMaterial(packet)) {
    return {
      ok: false,
      code: 'secret-prohibited',
      message: 'HandoffPacket mechanically rejects secret:true, credential keys, or secret token values',
    }
  }
  const bytes = utf8ByteLength(JSON.stringify(packet))
  const cap = Math.max(512, Math.floor(maxBytes))
  if (bytes > cap) {
    return {
      ok: false,
      code: 'handoff-too-large',
      message: `HandoffPacket size ${bytes}B exceeds configured limit ${cap}B`,
    }
  }
  return { ok: true, value: packet, bytes }
}

export function buildHandoffPacket(input: BuildHandoffPacketInput): HandoffGuardResult {
  const bindingKey = String(input.bindingKey ?? '').trim()
  if (!bindingKey) {
    return { ok: false, code: 'invalid-input', message: 'bindingKey is required' }
  }
  if (!Number.isInteger(input.generation) || input.generation < 1) {
    return { ok: false, code: 'invalid-input', message: 'generation must be a positive integer' }
  }
  if (input.metadata && containsSecretMaterial(input.metadata)) {
    return {
      ok: false,
      code: 'secret-prohibited',
      message: 'Secret material in handoff metadata is mechanically prohibited',
    }
  }
  const packet: HandoffPacket = Object.freeze({
    bindingKey,
    generation: input.generation,
    ...(typeof input.partitionKey === 'string' && input.partitionKey.trim()
      ? { partitionKey: input.partitionKey.trim() }
      : {}),
    ...(typeof input.commitmentId === 'string' && input.commitmentId.trim()
      ? { commitmentId: input.commitmentId.trim() }
      : {}),
    goalSummary: String(input.goalSummary ?? '').trim(),
    verifiedFacts: normalizeStringList(input.verifiedFacts, 64),
    artifactRefs: normalizeStringList(input.artifactRefs, 64),
    ...(typeof input.cursor === 'string' && input.cursor.trim() ? { cursor: input.cursor.trim() } : {}),
    committedSideEffectKeys: normalizeStringList(input.committedSideEffectKeys, 128),
    unknownSideEffectKeys: normalizeStringList(input.unknownSideEffectKeys, 128),
    blockers: normalizeStringList(input.blockers, 32),
    createdAt: typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? input.createdAt : Date.now(),
  })
  return validateHandoffPacket(packet, input.maxBytes ?? DEFAULT_MAX_HANDOFF_BYTES)
}
