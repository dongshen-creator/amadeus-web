// 本地 js-module 模板的受检适配示意；与宿主模块加载权限是两件事。
import { inspectInput, reject, timeoutSignal, validateOutput } from './处理协议.mjs';

export default async function run(input, ctx = {}) {
  if (ctx.signal?.aborted) throw new Error('cancelled');
  const checked = inspectInput(input);
  if (!checked.ok) throw Object.assign(new Error('input rejected'), { code: checked.code });
  const prefix = checked.value.config?.tag || 'processed';
  const trimmed = checked.value.text.trim();
  return {
    text: `${prefix}: ${trimmed}`,
    summary: `${prefix} (${trimmed.length} chars)`,
  };
}

// 无返回值或非法的结果不会被报告为成功。
export async function adaptJsModule(runFunction, input, { tag, allowConfigFields, maxInputBytes, timeoutMs = 500 } = {}) {
  const checked = inspectInput(input, { allowConfigFields, maxInputBytes });
  if (!checked.ok) return checked;
  if (typeof runFunction !== 'function') return reject('unsupported');
  const request = structuredClone(checked.value);
  const effective = { ...request.config, tag: tag ?? request.config?.tag ?? 'processed' };
  const limit = timeoutSignal(timeoutMs);
  Object.freeze(effective);
  const ctx = Object.freeze({ config: effective, signal: limit.signal });
  if (limit.signal.aborted) { limit.dispose(); return reject('cancelled'); }
  try {
    const value = await runFunction(request, ctx);
    if (limit.signal.aborted) return reject('cancelled'); // 拒收超时后迟到的输出。
    if (value === undefined) return reject('process-error');
    const result = validateOutput(value, { ...request, config: effective });
    return result.ok ? { ok: true, value: result.value } : result;
  } catch {
    return reject(limit.signal.aborted ? 'cancelled' : 'process-error');
  } finally {
    limit.dispose();
  }
}
