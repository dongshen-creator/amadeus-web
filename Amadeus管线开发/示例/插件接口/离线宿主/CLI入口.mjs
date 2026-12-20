// 单个 Node 子进程的最小 CLI JSON 回环；只做一次请求，不是宿主轮询器。
import { parseJsonBytes, reject } from './处理协议.mjs';
import run from './JS模块处理器.mjs';

process.once('SIGTERM', () => process.exit(0));

let lines = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { lines += chunk; });
process.stdin.on('end', async () => {
  if (process.argv.includes('--probe-crash')) { process.exitCode = 7; return; }
  const req = parseJsonBytes(new TextEncoder().encode(lines));
  if (!req.ok || req.value?.input === null || typeof req.value?.input !== 'object' || lines.length > 16384) {
    process.stdout.write('not-json\n'); return;
  }
  const value = { text: '' };
  const ctx = { ...req.value.config, signal: AbortSignal.timeout(250) };
  try {
    const out = await run(req.value.input, ctx);
    // 宿主仍需校验真实子进程输出；此处不输出错误栈或配置。
    process.stdout.write(JSON.stringify({ ok: true, value: out }) + '\n');
  } catch (err) {
    process.stdout.write(JSON.stringify(reject(err?.code === 'input rejected' ? 'invalid-input' : 'process-error')) + '\n');
  }
});
