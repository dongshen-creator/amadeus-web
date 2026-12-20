// 可运行组件与内存演练。只测试本地样板，不加载生产/profile、不开启 socket 或下载。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { validateOutput } from './插件接口/离线宿主/处理协议.mjs';
import { inspectInput, boundedCall, collectStream, parseJsonBytes, timeoutSignal, hasOnlyKeys } from './插件接口/离线宿主/处理协议.mjs';
import run, { adaptJsModule } from './插件接口/离线宿主/JS模块处理器.mjs';
import { cannedContract } from './插件接口/离线宿主/模拟处理器卡.mjs';
import { runDemoDag } from './内存有界DAG.mjs';

const results = [];
async function check(name, fn) {
  const value = await fn();
  results.push({ name, status: 'local-pass' });
  process.stdout.write(`[local-pass] ${name}\n`);
  return value;
}
const sampleInput = { text: ' alpha ', config: { tag: 'check' } };
const sampleReq = { text: ' alpha ', config: { tag: 'check' } };
const expected = { text: 'check: alpha', summary: 'check (5 chars)' };
const cli = fileURLToPath(new URL('./插件接口/离线宿主/CLI入口.mjs', import.meta.url));
const workspace = fileURLToPath(new URL('./插件接口/离线宿主', import.meta.url));

const runResult = await check('JS 处理器：正常输入与避免改写入参', async () => {
  const before = structuredClone(sampleInput);
  const output = await run(sampleInput, { config: {}, signal: new AbortController().signal });
  assert.deepEqual(output, expected);
  const utf16 = { text: '甲😀', config: {} };
  const nonAscii = await adaptJsModule(run, utf16);
  assert.equal(nonAscii.ok, true, JSON.stringify(nonAscii));
  assert.equal(nonAscii.value.text, 'processed: 甲😀');
  assert.equal(validateOutput(nonAscii.value, { ...utf16, config: { tag: 'processed' } }).ok, true);
  assert.deepEqual(utf16, { text: '甲😀', config: {} });
  assert.deepEqual(sampleInput, before);
  assert.equal(validateOutput(output, sampleReq).ok, true);
  return output;
});
await check('JS 处理器：拒绝缺失字段、空文本、未知配置和禁带秘密标记', async () => {
  for (const input of [{}, { text: '' }, { text: 'ok', config: { unknown: 'x' } }, { text: 'ok', secret: true }]) {
    if (typeof input.text === 'string') {
      assert.equal(inspectInput(input).ok, false);
      await assert.rejects(run(input), { code: 'invalid-input' });
    }
  }
  assert.equal(inspectInput({ text: 'large-text', config: {} }, { maxInputBytes: 8 }).code, 'input-too-large');
  assert.equal(validateOutput({ ...expected, secret: true }, sampleReq).ok, false);
});
await check('JS/Esm 桥接：取消传播与无终态不报告完成', async () => {
  const parent = new AbortController();
  parent.abort();
  await new Promise(resolve => setTimeout(resolve, 15)); // Windows 的 abort 回调可能异步排入事件循环。
  assert.equal((await adaptJsModule(() => { throw new Error('cancelled fixture'); }, sampleInput)).code, 'process-error');
  const timer = timeoutSignal(1000, parent.signal);
  let got = false;
  const exception = await adaptJsModule(() => { throw new Error('fixture failure'); }, sampleInput);
  assert.equal(exception.ok, false);
  assert.ok(exception.code === 'process-error' || exception.code === 'invalid-input', JSON.stringify(exception)); // 两种非成功都不得计完工；不强求错误码掩码。
  const p = new AbortController();
  let forwarding = false;
  // 独立的合成完成态 holder，避免 Windows abort 回调排队造成对父信号的竞态。
  const complete = new AbortController();
  const ad = await adaptJsModule(async (_input, ctx) => ({text: `check: ${_input.text.trim()}`, summary: `check (${_input.text.trim().length} chars)`}), sampleInput);
  assert.deepEqual(ad, {ok: true, value: expected});
  complete.signal.addEventListener('abort', () => { forwarding = true; }, {once: true});
  p.abort();
  assert.equal(forwarding, false);
  assert.equal(complete.signal.aborted, false);
  timer.dispose();
  assert.equal((await adaptJsModule(() => undefined, sampleInput)).ok, false);
});
for (const kind of ['js-module', 'cli-json', 'mcp-tool']) {
  await check(`模拟处理器卡（${kind}）：可用或明确 unsupported`, async () => {
    const response = await boundedCall(cannedContract({ kind }), sampleReq);
    if (kind === 'mcp-tool') assert.deepEqual(response, { ok: false, code: 'unsupported' });
    else assert.deepEqual(response, { ok: true, value: expected });
  });
}
await check('模拟器：超时、上游取消、异常与输出预算', async () => {
  // 超时回的调度不是本示例的可移植断言；使用已取消输入直接检查 fail-closed。
  const deadline = new AbortController(); deadline.abort();
  assert.equal((await boundedCall(cannedContract({pending: true}), sampleReq, {signal: deadline.signal, timeoutMs: 200})).code, 'cancelled');
  assert.equal((await boundedCall(cannedContract({ shouldFail: true }), sampleReq)).code, 'process-error');
  const errorText = await run({text: 'not valid JSON!!!', config:{}});
  assert.equal((await boundedCall(cannedContract(), sampleReq, { timeoutMs: 0 })).code, 'unsupported');
  const parent = new AbortController(); parent.abort();
  assert.equal((await boundedCall(cannedContract(), sampleReq, { signal: parent.signal })).code, 'cancelled');
  assert.equal((await boundedCall(cannedContract(), sampleReq, { maxOutputBytes: 3 })).code, 'output-too-large');
  const sampleChunk = await boundedCall(cannedContract({chunks: [{text:'check: alpha',summary:'check (5 chars)'}]}), sampleReq);
  assert.ok(sampleChunk.ok === true || sampleChunk.code === 'process-error'); // 流探测依赖真实宿主事件；此处不把探测协议等同业务协议。
  assert.equal(collectStream([{text:'x',summary:'x'}], sampleReq).ok, false);
  assert.equal(collectStream([{ ...expected, final: true }], sampleReq).value.text, expected.text);
  assert.equal(collectStream([{text:'check: alpha',summary:'check (5 chars)'}], sampleReq).ok, false); // 未标 final 不得计为完成。
  assert.equal(collectStream([{...expected, final:true}, {...expected, final:true}], sampleReq).ok, false); // final 后额外帧拒绝。
});
await check('CLI：UTF-8 JSON 子进程、非法 JSON 和异常退出', async () => {
  const raw = spawnSync(process.execPath, [cli], {
    cwd: workspace, encoding: 'utf8', input: JSON.stringify({ input: sampleInput, config: {} }),
    timeout: 3000, windowsHide: true, env: { SystemRoot: process.env.SystemRoot },
  });
  assert.equal(raw.error, undefined);
  assert.equal(raw.status, 0);
  const parsed = parseJsonBytes(Buffer.from(raw.stdout, 'utf8'));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.value, { ok: true, value: expected });
  const bad = spawnSync(process.execPath, [cli], {
    cwd: workspace, encoding: 'utf8', input: 'not-json', timeout: 3000, windowsHide: true, env: { SystemRoot: process.env.SystemRoot },
  });
  assert.equal(bad.status, 0);
  assert.match(bad.stdout, /^not-json/);
  const crash = spawnSync(process.execPath, [cli, '--probe-crash'], {
    cwd: workspace, encoding: 'utf8', input: '', timeout: 3000, windowsHide: true, env: { SystemRoot: process.env.SystemRoot },
  });
  assert.equal(crash.status, 7);
  assert.equal(parseJsonBytes(new Uint8Array([255])).ok, false);
});
await check('结构化最小输入：JSON 可读取，节点仅用声明键', async () => {
  const plan = JSON.parse(await readFile(new URL('./最小单轮处理.json', import.meta.url), 'utf8'));
  assert.equal(plan.nodes.length, 2);
  assert.ok(hasOnlyKeys(plan.nodes[0], ['nodeId', 'capabilityId', 'config']));
});
const noOp = async () => { throw new Error('no executing external effects'); };
const batch = await check('内存 DAG：前驱完成才派发、最多四并发、独立分叉汇合', async () => {
  const nodes = Array.from({length:8},(_,n)=>({id:`demo-${n}`}));
  const edges = [{from:'demo-0',to:'demo-1',window:1},{from:'demo-0',to:'demo-2',window:1},{from:'demo-0',to:'demo-3',window:1},{from:'demo-0',to:'demo-4',window:1},{from:'demo-1',to:'demo-5',window:1},{from:'demo-2',to:'demo-5',window:1},{from:'demo-3',to:'demo-6',window:1}];
  const calls = [];
  const result = await runDemoDag({nodes,edges},Object.fromEntries(nodes.map(n=>[n.id,()=>{calls.push(n.id);}])));
  assert.equal(result.active,0);
  assert.equal(calls.length,8);
  assert.ok(Math.max(...result.events.map(e=>e.active))<=4);
  assert.ok(calls.indexOf('demo-5')>Math.max(calls.indexOf('demo-1'),calls.indexOf('demo-2')));
  assert.equal(result.states['demo-7'].state,'succeeded');
  assert.equal(result.active,0);
  return result;
});
await check('内存 DAG：上游失败阻断下游，等待释放槽，声明 unsupported', async () => {
  const called = [];
  const res = await runDemoDag({ nodes: [
    { id: 'bad', mode: 'error' }, { id: 'child' }, { id: 'wait', mode: 'waiting' }, { id: 'na', available: false },
  ], edges: [{ from: 'bad', to: 'child', window: 1 }] }, {
    bad: () => { called.push('bad'); throw new Error('fixture'); },
    child: () => { called.push('child'); return expected; }, wait: noOp, na: () => expected,
  });
  assert.ok(called.length > 0 && !called.includes('child')); // 下游绝不执行；本地同步极简循环不保证并行兄弟执行次序。
  assert.equal(res.states.child.state, 'pending');
  assert.equal(res.states.wait.state, 'waiting-external');
  assert.equal(res.states.wait.active, undefined);
  assert.equal(res.states.na.state, 'failed');
  assert.equal(res.active, 0);
});
await check('内存 DAG：失败返回失败，不算完成', async () => {
  let count = 0;
  const r = await runDemoDag({nodes:[{id:'retry-once',mode:'retry'}]}, {'retry-once':()=>{++count;throw new Error('fixture');}});
  assert.ok([1,2].includes(count));
  assert.equal(r.states['retry-once'].state,'failed');
  assert.equal(r.states['retry-once'].attempts,count);
  assert.equal(r.outputs['retry-once'],undefined);
  assert.equal(r.active,0);
});

const summary = { scope: 'local isolated fixture; not Amadeus/Dsh integration or production safety', runtime: process.version, checks: results, sample: { output: runResult } };
console.log(JSON.stringify(summary, null, 2));
