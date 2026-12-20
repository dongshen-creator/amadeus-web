// 离线接口桩，不是 Amadeus/Cordis 的注册实现，也不做沙箱隔离。
import { isUtf8 } from 'node:buffer';

const byteBudget = 16384;
export const ERROR_CODES = Object.freeze({
  aborted: 'cancelled', invalidInput: 'invalid-input', unavailable: 'unsupported',
  busy: 'busy', error: 'process-error',
});
export function reject(code) { return { ok: false, code }; }
export function isRecord(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
export function hasOnlyKeys(x, allowed) {
  return x !== null && typeof x === 'object' && Object.keys(x).every(k => allowed.includes(k));
}

/** 检查本地输入对象，不把传入对象或配置改成宿主对象。 */
export function inspectInput(input, { maxInputBytes = 4096, allowConfigFields = ['tag'] } = {}) {
  if (!isRecord(input) || !hasOnlyKeys(input, ['text', 'config']) ||
      typeof input.text !== 'string' || !input.text.trim() || input.text.length > 256 ||
      !isRecord(input.config ?? {}) || !hasOnlyKeys(input.config ?? {}, allowConfigFields) ||
      (input.config?.tag !== undefined && (typeof input.config.tag !== 'string' ||
          !/^[a-z][a-z0-9-]{0,23}$/u.test(input.config.tag)))) {
    return reject(ERROR_CODES.invalidInput);
  }
  const copy = structuredClone(input);
  if (Buffer.byteLength(JSON.stringify(copy), 'utf8') > maxInputBytes) return reject('input-too-large');
  return { ok: true, value: copy };
}

/** 单条输出必须有有限字段与匹配的字符数；非终态输出只用来演示 collectStream。 */
export function validateOutput(output, request) {
  if (!hasOnlyKeys(request, ['text', 'config']) || typeof request.text !== 'string' ||
      !hasOnlyKeys(request.config ?? {}, ['tag']) || !/^(?:[a-z][a-z0-9-]{0,23})?$/.test(request.config?.tag ?? '')) {
    return reject(ERROR_CODES.invalidInput);
  }
  if (!hasOnlyKeys(output, ['text', 'summary', 'final']) ||
      typeof output.text !== 'string' || !output.text || output.text.length > 512 ||
      typeof output.summary !== 'string' || !output.summary || output.summary.length > 512 ||
      (output.final !== undefined && typeof output.final !== 'boolean')) {
    return reject(ERROR_CODES.invalidInput);
  }
  const prefix = request.config?.tag || 'processed';
  if (output.summary !== `${prefix} (${request.text.trim().length} chars)` ||
      output.text !== `${prefix}: ${request.text.trim()}`) {
    return reject(ERROR_CODES.error);
  }
  return { ok: true, value: structuredClone(output) };
}

/** 本地离线演练用显式期限；宿主真实实现应等待自己的持久化计时/事件机制。 */
export function timeoutSignal(ms, parent = null) {
  const controller = new AbortController();
  let expired = false;
  const forward = () => controller.abort(parent.reason);
  if (parent?.aborted) forward(); else parent?.addEventListener('abort', forward, { once: true });
  const timer = setTimeout(() => { if (!controller.signal.aborted) { expired = true; controller.abort(new Error('deadline')); } }, ms);
  timer.unref?.();
  return {
    signal: controller.signal,
    get expired() { return expired; },
    dispose() { clearTimeout(timer); parent?.removeEventListener('abort', forward); },
  };
}

/** 将结果归一到两种状态：成功或拒绝/进程失败均不能自动重放副作用。 */
export function boundedCall(contract, request, { timeoutMs = 500, signal = null, maxOutputBytes = byteBudget, maxChunks = 16 } = {}) {
  return new Promise(resolve => {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 10000 ||
        maxOutputBytes < 1 || !Number.isSafeInteger(maxOutputBytes) || maxChunks < 1) {
      resolve(reject(ERROR_CODES.unavailable));
      return;
    }
    let settled = false, streamIterator = null;
    const finish = result => {
      if (settled) return;
      if (result.code === 'timeout' || result.code === 'cancelled' || result.code === 'output-too-large') {
        Promise.resolve().then(() => streamIterator?.return?.()).catch(() => {});
      }
      settled = true; limit.dispose(); signal?.removeEventListener('abort', abort); resolve(result);
    };
    const limit = timeoutSignal(timeoutMs, signal);
    if (!contract || contract.available === false || typeof contract.call !== 'function') {
      finish(reject(contract?.available === false ? ERROR_CODES.unavailable : ERROR_CODES.error));
      return;
    }
    const abort = () => finish(reject(limit.expired ? 'timeout' : ERROR_CODES.aborted));
    signal?.addEventListener('abort', abort, { once: true });
    limit.signal.addEventListener('abort', abort, { once: true });
    if (limit.signal.aborted) { abort(); return; }
    Promise.resolve().then(() => contract.call(request, { signal: limit.signal })).then(stream => {
      if (settled) {
        if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
          const orphan = stream[Symbol.asyncIterator]();
          Promise.resolve().then(() => orphan.return?.()).catch(() => {});
        }
        return;
      }
      const readStream = contract.final === true && stream !== undefined;
      if (readStream && (typeof stream !== 'object' || stream === null ||
          typeof stream[Symbol.asyncIterator] !== 'function')) {
        finish(reject(ERROR_CODES.error)); return;
      }
      if (readStream) {
        streamIterator = stream[Symbol.asyncIterator]();
        Promise.resolve(streamIterator.next()).then(first => {
          if (settled) return;
          if (first.done) { finish(reject(ERROR_CODES.error)); return; }
          const bytes = Buffer.byteLength(JSON.stringify(first.value), 'utf8');
          if (bytes > maxOutputBytes) { finish(reject('output-too-large')); return; }
          finish({ ok: true, value: first.value });
        }).catch(() => finish(reject(limit.expired ? 'timeout' : ERROR_CODES.error)));
      } else {
        const bytes = Buffer.byteLength(JSON.stringify(stream), 'utf8');
        if (bytes > maxOutputBytes) finish(reject('output-too-large'));
        else finish({ ok: true, value: stream });
      }
    }).catch(() => finish(reject(limit.expired ? 'timeout' : limit.signal.aborted ? ERROR_CODES.aborted : ERROR_CODES.error)));
  });
}

/** 消费的多帧验证器；不把未标明 final 的单帧误报为完成。 */
export function collectStream(chunks, request, { maxChunks = 16, maxOutputBytes = byteBudget } = {}) {
  if (!Array.isArray(chunks) || chunks.length > maxChunks) return reject('output-too-large');
  let bytes = 0, final = null;
  for (const chunk of chunks) {
    if (request.signal?.aborted) return reject(ERROR_CODES.aborted);
    bytes += Buffer.byteLength(JSON.stringify(chunk), 'utf8');
    if (bytes > maxOutputBytes) return reject('output-too-large');
    const checked = validateOutput(chunk, request);
    if (!checked.ok) return checked;
    if (final) return reject('stream-ended-before-ack'); // final 后有业务数据，拒绝误计成功
    if (chunk.final === true) final = checked.value;
  }
  return final ? { ok: true, value: final } : reject('stream-ended-before-ack');
}

/** Node 内置 JSON.parse；不手写 JSON 语法解析器、不降级成 eval。 */
export function parseJsonBytes(raw, maxBytes = 16384) {
  if (!(raw instanceof Uint8Array) || raw.byteLength > maxBytes || !isUtf8(raw)) return reject('invalid-json');
  try { return { ok: true, value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) }; }
  catch { return reject('invalid-json'); }
}
