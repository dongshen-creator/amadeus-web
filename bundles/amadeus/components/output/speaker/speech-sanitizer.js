/* @local/amadeus/components/output/speaker/speech-sanitizer.js
 * Single-source-of-truth streaming avatar tag parser & dual-track speech/subtitle sanitizer.
 * Extracted from studio-bridge.js (M2-G1 Glue Decomposition Item #1) to eliminate duplicate regex maintenance. */

export const VALID_EXPRESSIONS = new Set([
  'neutral',
  'joy',
  'smile1',
  'smile2',
  'shy',
  'shy2',
  'surprise',
  'anger',
  'sadness',
  'unhappy',
])

export const VALID_MOTIONS = new Set([
  'neutral',
  'joy',
  'smile1',
  'smile2',
  'shy',
  'shy2',
  'surprise',
  'anger',
  'sadness',
  'unhappy',
  'random1',
  'random2',
  'random3',
  'random4',
  'random5',
])

export const BARE_AVATAR_TAG_RE =
  /[\[\【]\s*(?:(?:exp|expression|mot|motion)\s*[:：=]\s*[^\[\]\【\】\r\n]{1,48}|(?:neutral|normal|calm|serious|focused|joy|happy|excited|smile|smug|proud|confident|shy|blush|tsundere|embarrassed|surprise|surprised|shock|shocked|anger|angry|annoyed|mad|sad|sadness|sorry|unhappy|helpless|sigh|worried|think|thinking|random|wave|nod|tilt|cheer|shrug|explain|idle)\d*|(?:微笑|浅笑|轻笑|笑|得意|害羞|脸红|傲娇|慌张|惊讶|震惊|生气|恼火|难过|伤心|无奈|叹气|思考|认真|严肃|开心|高兴|点头|摆手|挥手|歪头|摊手))\s*[\]\】]/gi

export const EMOTION_TO_LIVE2D = Object.freeze({
  neutral: Object.freeze({ expression: 'smile1', motion: 'random1' }),
  happy: Object.freeze({ expression: 'joy', motion: 'joy' }),
  smile: Object.freeze({ expression: 'smile1', motion: 'smile1' }),
  shy: Object.freeze({ expression: 'shy', motion: 'shy' }),
  surprised: Object.freeze({ expression: 'surprise', motion: 'surprise' }),
  focused: Object.freeze({ expression: 'smile2', motion: 'random2' }),
  concerned: Object.freeze({ expression: 'unhappy', motion: 'unhappy' }),
  anger: Object.freeze({ expression: 'anger', motion: 'anger' }),
  sadness: Object.freeze({ expression: 'sadness', motion: 'sadness' }),
})

const AVATAR_TAG_STRIP_RE = /[\[\【]\s*(?:exp|expression|mot|motion)\s*[:：=]\s*[^\[\]\【\】\r\n]{1,48}\s*[\]\】]/gi
const AVATAR_TAG_TAIL_RE = /[\[\【]\s*(?:exp|expression|mot|motion)\s*[:：=][^\[\]\【\】\r\n]*$/i
const INTERNAL_PREFIX_STRIP_RE =
  /[\[\【]\s*(?:主动汇报|系统通知|免打扰外围留档|后台通知|任务汇报|proactive|system)\s*[:：=][^\[\]\【\】\r\n]{0,160}\s*[\]\】]/gi
const INTERNAL_PREFIX_TAIL_RE =
  /[\[\【]\s*(?:主动汇报|系统通知|免打扰外围留档|后台通知|任务汇报|proactive|system)\s*[:：=][^\[\]\【\】\r\n]*$/i
const SIGNAL_BLOCK_STRIP_RE = /<\s*amadeus_signal\s*>[\s\S]*?<\s*\/\s*amadeus_signal\s*>/gi
const SIGNAL_BLOCK_TAIL_RE = /<\s*amadeus_signal\s*>[\s\S]*$/i
const DUAL_TRACK_STRIP_RE = /<\/?\s*(?:sub_track|tts_track|clause)\s*>/gi
const DUAL_TRACK_TAIL_RE = /<\/?\s*(?:sub_track|tts_track|clause)[^>]*$/i
const SILENCE_ANGLE_STRIP_RE = /<\|\s*silence\s*\|>/gi
const SILENCE_ANGLE_TAIL_RE = /<\|\s*(?:s(?:i(?:l(?:e(?:n(?:c(?:e(?:\s*\|?)?)?)?)?)?)?)?)?$/i
const SILENCE_ORPHAN_STRIP_RE = /(?:^|[\s\u3000\u4e00-\u9fff])\|?\s*(?:silence|ilence|lence|ence|nce|ce)\s*\|>(?=$|[\s\u3000\u4e00-\u9fff,.!?，。！？])/gi
const SILENCE_ORPHAN_INLINE_RE = /(?:\|\s*silence\s*\|>|(?:^|(?<=[\s\u3000\u4e00-\u9fff]))(?:silence|ilence|lence|ence|nce|ce)\s*\|>)/gi
const SILENCE_ORPHAN_EXACT_RE = /^\s*(?:<?\|?\s*silence\s*\|?>?|\|?\s*(?:ilence|lence|ence|nce|ce)\s*\|>?)\s*$/i
const SILENCE_BRACKET_STRIP_RE = /[\[\【]\s*(?:silence|silent|act\s*[:：=]\s*silence)\s*[\]\】]/gi
const SILENCE_BRACKET_TAIL_RE = /[\[\【]\s*(?:silence|silent|act\s*[:：=]\s*silence)[^\]\】\r\n]*$/i

/** Returns true when raw text consists solely of silence directives or truncated silence fragments (e.g. "<|silence|>", "silence|>", "ence|>"). */
export function isSilenceOnlyDirective(raw) {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (SILENCE_ORPHAN_EXACT_RE.test(trimmed)) return true
  const stripped = trimmed
    .replace(SILENCE_ANGLE_STRIP_RE, '')
    .replace(SILENCE_ANGLE_TAIL_RE, '')
    .replace(SILENCE_ORPHAN_INLINE_RE, '')
    .replace(SILENCE_ORPHAN_STRIP_RE, '')
    .replace(SILENCE_BRACKET_STRIP_RE, '')
    .replace(SILENCE_BRACKET_TAIL_RE, '')
    .trim()
  return stripped.length === 0
}

/** Strips avatar directives, silence primitives, orphan silence fragments, internal proactive tags, <amadeus_signal> blocks, and dual-track markup. */
export function stripAvatarControlTags(raw) {
  if (typeof raw !== 'string' || !raw) return ''
  const out = raw
    .replace(SIGNAL_BLOCK_STRIP_RE, '')
    .replace(SIGNAL_BLOCK_TAIL_RE, '')
    .replace(DUAL_TRACK_STRIP_RE, '')
    .replace(DUAL_TRACK_TAIL_RE, '')
    .replace(SILENCE_ANGLE_STRIP_RE, '')
    .replace(SILENCE_ANGLE_TAIL_RE, '')
    .replace(SILENCE_ORPHAN_INLINE_RE, '')
    .replace(SILENCE_ORPHAN_STRIP_RE, '')
    .replace(SILENCE_BRACKET_STRIP_RE, '')
    .replace(SILENCE_BRACKET_TAIL_RE, '')
    .replace(INTERNAL_PREFIX_STRIP_RE, '')
    .replace(INTERNAL_PREFIX_TAIL_RE, '')
    .replace(AVATAR_TAG_STRIP_RE, '')
    .replace(AVATAR_TAG_TAIL_RE, '')
    .replace(BARE_AVATAR_TAG_RE, '')
    .trim()
  return SILENCE_ORPHAN_EXACT_RE.test(out) ? '' : out
}

/**
 * Streaming filter that parses & strips inline LLM avatar control directives ([exp:shy][mot:shy])
 * and silence primitives (<|silence|>, [silence], [silent], [act:silence]) across arbitrary chunk boundaries,
 * emitting deduplicated Live2D patches immediately without leaking tag syntax or swallowing ordinary `<`.
 */
export function createAvatarTagFilter(onAvatarAction) {
  let pending = ''
  let lastActionKey = ''
  let sawSilence = false
  const emitDedup = (patch) => {
    const key = `${patch.expression || ''}|${patch.motion || ''}`
    if (!key || key === '|' || key === lastActionKey) return
    lastActionKey = key
    if (typeof onAvatarAction === 'function') onAvatarAction(patch)
  }
  const tagRe = /^[\[\【]\s*(exp|expression|mot|motion)\s*[:：=]\s*([a-z0-9_\u4e00-\u9fff]+)\s*[\]\】]$/i
  const silenceBracketRe = /^[\[\【]\s*(?:silence|silent|act\s*[:：=]\s*silence)\s*[\]\】]$/i
  const silenceAngleFullRe = /^<\|\s*silence\s*\|>/i
  const silenceOrphanFullRe = /^(?:\|\s*silence|(?:silence|ilence|lence|ence|nce|ce))\s*\|>/i
  const ORPHAN_TARGETS = ['|silence|>', 'silence|>', 'ilence|>', 'lence|>', 'ence|>', 'nce|>', 'ce|>']
  const isPartialAngleSilencePrefix = (buf) => {
    if (!buf || buf[0] !== '<') return false
    if (buf === '<') return true
    if (!buf.startsWith('<|')) return false
    const rest = buf.slice(2).toLowerCase()
    const trimmed = rest.replace(/^\s+/, '')
    if (!trimmed) return true
    if ('silence'.startsWith(trimmed)) return true
    if (trimmed.startsWith('silence')) {
      const after = trimmed.slice('silence'.length).replace(/^\s+/, '')
      return after === '' || after === '|' || after === '|>'
    }
    return false
  }
  const isPartialOrphanSilencePrefix = (buf) => {
    if (!buf) return false
    const compact = buf.toLowerCase().replace(/\s+/g, '')
    if (!compact || compact.length > 10) return false
    for (const target of ORPHAN_TARGETS) {
      if (target.startsWith(compact)) return true
    }
    return false
  }
  const findEarliestTriggerIdx = (buf) => {
    let best = -1
    for (let i = 0; i < buf.length; i += 1) {
      const ch = buf[i]
      if (ch === '[' || ch === '【' || ch === '<' || ch === '|') {
        best = i
        break
      }
      const lc = ch.toLowerCase()
      if (lc === 's' || lc === 'i' || lc === 'l' || lc === 'e' || lc === 'n' || lc === 'c') {
        /* Only pause on ASCII letters at a boundary (start, whitespace, or non-ASCII) so mid-word letters stream immediately. */
        const prev = i > 0 ? buf[i - 1] : ''
        const atBoundary = i === 0 || !/[a-zA-Z0-9_]/.test(prev)
        if (atBoundary) {
          const slice = buf.slice(i)
          if (silenceOrphanFullRe.test(slice) || isPartialOrphanSilencePrefix(slice)) {
            best = i
            break
          }
        }
      }
    }
    return best
  }

  const emitCleaned = (raw, flushAll) => {
    pending += String(raw ?? '')
    let out = ''
    let guard = 0
    while (pending.length > 0 && guard < 256) {
      guard += 1
      const openIdx = findEarliestTriggerIdx(pending)
      if (openIdx === -1) {
        out += pending
        pending = ''
        break
      }
      if (openIdx > 0) {
        out += pending.slice(0, openIdx)
        pending = pending.slice(openIdx)
      }
      if (pending[0] === '<') {
        const angleMatch = silenceAngleFullRe.exec(pending)
        if (angleMatch) {
          sawSilence = true
          pending = pending.slice(angleMatch[0].length)
          continue
        }
        if (isPartialAngleSilencePrefix(pending)) {
          if (flushAll) {
            /* Trailing incomplete <|sil... fragment at stream end: treat as silence fragment if >= '<|s', else emit literal '<' */
            if (/^<\|\s*s/i.test(pending)) {
              sawSilence = true
              pending = ''
            } else {
              out += pending
              pending = ''
            }
          }
          break
        }
        /* Ordinary '<' (e.g. "x < 3"): emit literal '<' immediately without delaying normal text! */
        out += '<'
        pending = pending.slice(1)
        continue
      }
      if (pending[0] !== '[' && pending[0] !== '【') {
        const orphanMatch = silenceOrphanFullRe.exec(pending)
        if (orphanMatch) {
          sawSilence = true
          pending = pending.slice(orphanMatch[0].length)
          continue
        }
        if (isPartialOrphanSilencePrefix(pending)) {
          if (flushAll) {
            /* Only drop trailing partial fragments that contain an explicit control pipe '|', preserving ordinary English words! */
            if (/^(?:\|\s*s|(?:silence|ilence|lence|ence|nce|ce)\s*\|)/i.test(pending)) {
              sawSilence = true
              pending = ''
            } else {
              out += pending
              pending = ''
            }
          }
          break
        }
        /* Not a silence fragment (e.g. normal word "since" or literal '|'): emit first char and continue immediately. */
        out += pending[0]
        pending = pending.slice(1)
        continue
      }
      const closeCh = pending[0] === '【' ? '】' : ']'
      const closeIdx = pending.indexOf(closeCh)
      if (closeIdx === -1) {
        if (flushAll || pending.length > 40) {
          if (SILENCE_BRACKET_TAIL_RE.test(pending)) {
            sawSilence = true
          } else {
            out += pending
          }
          pending = ''
        }
        break
      }
      const candidate = pending.slice(0, closeIdx + 1)
      if (silenceBracketRe.test(candidate)) {
        sawSilence = true
        pending = pending.slice(closeIdx + 1).replace(/^\s+/, '')
        continue
      }
      const match = tagRe.exec(candidate)
      if (match) {
        const kind = match[1].toLowerCase()
        const value = match[2].toLowerCase()
        if ((kind === 'exp' || kind === 'expression') && VALID_EXPRESSIONS.has(value)) {
          emitDedup({ expression: value })
        } else if ((kind === 'mot' || kind === 'motion') && VALID_MOTIONS.has(value)) {
          emitDedup({ motion: value })
        }
        pending = pending.slice(closeIdx + 1).replace(/^\s+/, '')
      } else if (BARE_AVATAR_TAG_RE.test(candidate)) {
        BARE_AVATAR_TAG_RE.lastIndex = 0
        const inner = candidate.slice(1, -1).trim().toLowerCase()
        if (VALID_EXPRESSIONS.has(inner)) emitDedup({ expression: inner })
        else if (VALID_MOTIONS.has(inner)) emitDedup({ motion: inner })
        else if (/^think/.test(inner)) emitDedup({ motion: 'random1' })
        else if (/^ang/.test(inner)) emitDedup({ expression: 'anger', motion: 'anger' })
        else if (/^sad/.test(inner)) emitDedup({ expression: 'sadness', motion: 'sadness' })
        else if (/^shy/.test(inner)) emitDedup({ expression: 'shy', motion: 'shy' })
        else if (/^smile/.test(inner)) emitDedup({ expression: 'smile1', motion: 'smile1' })
        pending = pending.slice(closeIdx + 1).replace(/^\s+/, '')
      } else {
        BARE_AVATAR_TAG_RE.lastIndex = 0
        out += candidate
        pending = pending.slice(closeIdx + 1)
      }
    }
    return out
  }

  return {
    push: (delta) => emitCleaned(delta, false),
    flush: () => emitCleaned('', true),
    didSeeSilence: () => sawSilence,
  }
}
