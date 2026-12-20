// 离线教学映射。只有公开夹具接入、版本对象与重放表，不含真实 UI 认证、渠道或外部副作用。
import { createFixtureEnvelope, inspectEnvelope, makeReceipt } from './插件接口/离线宿主/输入守门.mjs';

export function createPrivateHandoff() {
  const records = new Map(), seen = new Set();
  return Object.freeze({
    act({ input, nowMs, committed = true }) {
      if (!committed) return Object.freeze({ state: 'unsupported', code: 'not-admitted' });
      if (seen.has(input.messageId)) return makeReceipt('receive', input, nowMs, 'duplicate');
      if (records.has('pending-control')) return makeReceipt('receive', input, nowMs, 'busy');
      const envelope = inspectEnvelope(input, nowMs);
      if (!envelope.ok) return Object.freeze({ state: 'rejected', code: envelope.code });
      seen.add(input.messageId);
      const artifact = Object.freeze({ handleId: `demo-known-source-${input.messageId}`, version: 1, mediaType: 'text/plain', bytes: Buffer.byteLength(input.payload.text), text: input.payload.text });
      records.set(artifact.handleId, artifact);
      const intent = { recordKind: 'internal-record', text: input.payload.text, artifact: { ...artifact, text: undefined } };
      return Object.freeze({ state: 'admitted', to: 'demo-local-inbox', intent });
    },
    receipt(requestId, state, nowMs, disposition) {
      return makeReceipt(state, { messageId: requestId, correlationId: requestId }, nowMs, disposition);
    },
    inspect() {
      // 只报告记录的稳定摘要与尺寸，不返回内存里的原文字段。
      return { revision: records.size, records: [...records.values()].map(({ bytes, version }) => ({ bytes, version })) };
    },
  });
}

/** 纯合成门：先确认该收件人可接收、GW 已采纳意图，再由局部桩返回接收状态。 */
export async function deliverLocalFixtureConnection(handoff, connection, input, nowMs) {
  const check = inspectEnvelope(input, nowMs);
  if (!check.ok) return { state: 'not-admitted', receipt: { state: 'receive', code: check.code } };
  const admission = handoff.act({ input: check.value, nowMs, committed: true });
  if (admission.state !== 'admitted') return { state: 'not-admitted', receipt: admission };
  if (!connection || typeof connection.submit !== 'function') return { state: 'local-handoff', receipt: null };
  const sent = await connection.submit({ kind: 'data', intent: admission.intent });
  const provisional = handoff.receipt(input.messageId, sent?.accepted ?? 'unsupported', nowMs, 'accepted');
  if (sent?.accepted === 'control-applied' && sent.receiptId && sent.version === 1 &&
      sent.runId === 'demo-run-001' && sent.revision === 2 && sent.generation === input.generation &&
      sent.correlationId === input.correlationId && sent.upstream === input.messageId && sent.causationId === input.causationId) {
    return { state: 'control-applied', receipt: { ...provisional, downstream: sent.receiptId } };
  }
  if (sent?.accepted === 'receive') return { state: 'ack-pending', receipt: provisional }; // 不代表 local commit 生效。
  return { state: 'not-admitted', receipt: provisional }; // 未应用或证据无效，须明确拒绝原因，无排干或发送成功。
}

export { createFixtureEnvelope };
