// 仅本地不可路由的模拟处理器：无 DSH 注册/网络/真实队列。
export function cannedContract({ kind = 'js-module', chunks = null, shouldFail = false, pending = false } = {}) {
  return Object.freeze({
    available: kind !== 'mcp-tool', final: Array.isArray(chunks),
    async call(request, ctx) {
      if (kind === 'mcp-tool') return; // 明确不提供真实 MCP 处理器
      if (pending) return new Promise(() => {}); // 用于证明 timeout 不返回成功
      if (shouldFail) throw new Error('local fixture failure');
      const { config = {}, text } = request;
      const trimmed = text.trim();
      const message = { text: `${config.tag || 'processed'}: ${trimmed}` };
      message.summary = `${config.tag || 'processed'} (${trimmed.length} chars)`;
      if (chunks !== null) return (async function* () {
        for (const item of chunks) { if (ctx.signal.aborted) return; yield item; }
        yield { ...message, final: true };
      })();
      return message;
    },
  });
}
