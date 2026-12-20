// 本地包络检查，与真正 HostAuthEvidence/GrantLedger 无关。
import { isRecord } from './处理协议.mjs';

export const guard = Object.freeze({ protocolVersion: '1.0.0', source: 'external-observation', audience: 'demo-reader' });
const HOST_DERIVED = Object.freeze({ trustedSource: 'human-ui', audience: 'demo-reader', grantRevision: 4 });
const utf8 = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** host 参数只能由受信本地装配器直接传入，不能读入信封里的任何角色/权限值。 */
export function inspectEnvelope(value, nowMs, binding = HOST_DERIVED) {
  const rejectCode = code => ({ ok: false, code });
  if (!Number.isFinite(nowMs) || utf8(value) > 4096) return rejectCode(utf8(value) > 4096 ? 'payload-too-large' : 'invalid-envelope');
  if (!isRecord(value) || value.protocolVersion !== guard.protocolVersion || value.kind !== 'context' ||
      value.classification !== 'demo-public-text' || value.dataPurpose !== 'internal-record' ||
      value.provenance?.kind !== 'fact' || !Array.isArray(value.provenance.evidenceIds) ||
      value.provenance.evidenceIds.length < 1 || typeof value.provenance.summary !== 'string' ||
      !value.payload || Object.keys(value.payload).some(k => k !== 'text') ||
      typeof value.payload.text !== 'string' || value.payload.text.length > 256) {
    return rejectCode('invalid-envelope');
  }
  // 这个确知的安全业务字段，不是通用正则保密器。真实系统还须完整字段白名单/秘密扫描。
  if (/[A-Za-z]:\\|(?:^|\/)[A-Za-z0-9._-]+\/.+\.(?:json|ya?ml|db|sqlite|toml|ini)\b|(?:https?:\/\/)|Bearer\s|\b(?:sk|ghp)[-_]|\bapi_key\s*=|_FILE_CO=/i.test(value.payload.text)) {
    return rejectCode('invalid-envelope');
  }
  if (!Number.isFinite(nowMs) || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= nowMs ||
      !Number.isSafeInteger(value.generation) || value.generation !== binding.grantRevision ||
      value.audience !== binding.audience || value.principalId !== 'demo-owner') {
    return rejectCode('unauthorized');
  }
  if (utf8(value) > 4096) return rejectCode('payload-too-large');
  return { ok: true, value: structuredClone(value) };
}

export function createFixtureEnvelope({ messageId, causationId = null, text }) {
  if (!uuid.test(messageId) || !text.trim() || !/^[\p{Script=Han}\p{L}\p{N} ，。；、！？:.,? -]{1,256}$/u.test(text) ||
      causationId !== null && !uuid.test(causationId)) {
    throw new RangeError('demo: only caller-injected public text');
  }
  return {
    protocolVersion: '1.0.0', messageId, correlationId: messageId, causationId,
    participantId: 'fixture-input', principalId: 'demo-owner', sessionId: null, personaId: 'demo-subject',
    generation: 4, frameRevision: 1, taskId: null, taskRevision: null,
    kind: 'context', classification: 'demo-public-text', dataPurpose: 'internal-record',
    provenance: { kind: 'fact', originId: 'caller-fixture', evidenceIds: ['fixture-read-001'], summary: '已明确标注的输入夹具' },
    payload: { text }, audience: 'demo-reader', expiresAt: 2000,
  };
}

export function makeReceipt(state, request, nowMs, disposition) {
  return Object.freeze({
    state, disposition, receiptId: `local-receipt-${request.messageId}`, requestMessageId: request.messageId,
    correlationId: request.correlationId, targetId: 'offline-demo', recordedAt: nowMs,
  });
}
