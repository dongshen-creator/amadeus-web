/* Slim streaming helper for optional memory-only OpenAI-compatible chat & sentence chunking.
   ASR and TTS engines now live exclusively inside amadeus-stage-asr and amadeus-stage-tts. */

function normalizeBaseUrl(rawUrl, fallback) {
  const trimmed = typeof rawUrl === 'string' && rawUrl.trim().length > 0 ? rawUrl.trim() : fallback
  return trimmed.replace(/\/+$/, '')
}

export function createSentenceChunker(onSentence) {
  let buffer = ''
  let emittedCount = 0
  const strongBoundaryRe = /([。！？!?；;…\n]+|(?:\.\s))/g
  const firstClauseBoundaryRe = /([，,。！？!?；;…\n]+|(?:\.\s))/g

  const emitClean = (piece) => {
    const clean = piece.trim()
    if (clean.length >= 2) {
      emittedCount += 1
      onSentence(clean)
      return true
    }
    return false
  }

  return {
    push(delta) {
      if (typeof delta !== 'string' || delta.length === 0) return
      buffer += delta

      /* Fast-path clause 1 (8~16 chars at any clause boundary) so TTS starts playing well before LLM completes. */
      if (emittedCount === 0 && buffer.length >= 8) {
        firstClauseBoundaryRe.lastIndex = 0
        let m
        while ((m = firstClauseBoundaryRe.exec(buffer)) !== null) {
          const end = m.index + m[0].length
          if (end >= 8) {
            if (emitClean(buffer.slice(0, end))) {
              buffer = buffer.slice(end)
              break
            }
          }
        }
        if (emittedCount === 0 && buffer.length >= 24) {
          if (emitClean(buffer.slice(0, 16))) {
            buffer = buffer.slice(16)
          }
        }
      }

      let match
      let lastIndex = 0
      strongBoundaryRe.lastIndex = 0
      while ((match = strongBoundaryRe.exec(buffer)) !== null) {
        const end = match.index + match[0].length
        const piece = buffer.slice(lastIndex, end)
        if (emitClean(piece)) {
          lastIndex = end
        }
      }
      if (lastIndex > 0) {
        buffer = buffer.slice(lastIndex)
      } else if (buffer.length >= 18) {
        const commaIdx = Math.max(buffer.lastIndexOf('，'), buffer.lastIndexOf(','))
        if (commaIdx >= 10) {
          if (emitClean(buffer.slice(0, commaIdx + 1))) {
            buffer = buffer.slice(commaIdx + 1)
          }
        }
      }
    },
    flush() {
      const rest = buffer.trim()
      buffer = ''
      if (rest.length > 0) {
        emittedCount += 1
        onSentence(rest)
      }
    },
  }
}

export async function streamOpenAiCompatibleChat({
  baseUrl,
  apiKey,
  model,
  messages,
  maxTokens = 512,
  temperature = 0.7,
  signal,
  onDelta,
}) {
  if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length === 0) {
    return { ok: false, code: 'missing-credentials', message: 'LLM API key is not configured.' }
  }
  const root = normalizeBaseUrl(baseUrl, 'https://api.deepseek.com/v1')
  const endpoint = root.endsWith('/chat/completions') ? root : `${root}/chat/completions`

  let response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: model || 'deepseek-chat',
        messages,
        max_tokens: maxTokens,
        temperature,
        stream: true,
      }),
      signal,
    })
  } catch (err) {
    if (signal?.aborted) return { ok: true, text: '', interrupted: true }
    return { ok: false, code: 'network-error', message: err instanceof Error ? err.message : String(err) }
  }

  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => '')
    return {
      ok: false,
      code: 'http-error',
      message: `LLM HTTP ${response.status}: ${errText.slice(0, 240)}`,
    }
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let sseBuffer = ''
  let fullText = ''
  let interrupted = false

  try {
    while (true) {
      if (signal?.aborted) {
        interrupted = true
        break
      }
      const { value, done } = await reader.read()
      if (done) break
      sseBuffer += decoder.decode(value, { stream: true })
      const lines = sseBuffer.split(/\r?\n/)
      sseBuffer = lines.pop() ?? ''

      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') break
        try {
          const parsed = JSON.parse(data)
          const delta = parsed?.choices?.[0]?.delta?.content
          if (typeof delta === 'string' && delta.length > 0) {
            fullText += delta
            if (typeof onDelta === 'function') onDelta(delta)
          }
        } catch {
          /* Ignore malformed partial SSE frames. */
        }
      }
    }
  } catch (err) {
    if (signal?.aborted) {
      interrupted = true
    } else {
      return { ok: false, code: 'stream-error', message: err instanceof Error ? err.message : String(err) }
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      /* Ignore cancel cleanup errors. */
    }
  }

  return { ok: true, text: fullText, interrupted }
}
