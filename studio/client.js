/* DeepSeek Harness Native Web UI Client plugin for @local/amadeus-live-studio (M1.5-G5):
 * Zero iframes, zero Demo fake shells/placeholders, zero Emoji.
 * Natively mounts into DSH `main` (f-studio), `ctx.sidebarRightTabs` (f-sidebar), `shell.overlay` (f-ambient capsule),
 * `settings.section`, and `plugins.bundle.config`, integrating `--dsw-alias-*` theme tokens, native permission presets,
 * native model directory, native `@deepseek-ai/dsh-timeline` projections, and a singleton zero-leak Live2D stage controller.
 */
window.__ModuleLoader__.load({
  id: '@local/amadeus-live-studio',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PANEL_ID = 'amadeus-live-studio'
    const STYLE_ID = 'amadeus-native-tokens'

    /* Unified 24x24 / 1.5px linear SVG icon paths (zero Emoji). */
    const ICON_PATHS = {
      mic: [
        h('path', { key: 'p1', d: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z' }),
        h('path', { key: 'p2', d: 'M5 11a7 7 0 0 0 14 0M12 18v3' }),
      ],
      micOff: [
        h('path', { key: 'p1', d: 'M9 6a3 3 0 0 1 6 0v3M15 11.5A3 3 0 0 1 9 9' }),
        h('path', { key: 'p2', d: 'M5 11a7 7 0 0 0 11 5.6M12 18v3M4 4l16 16' }),
      ],
      video: [h('path', { key: 'p1', d: 'M4 7h11v10H4zM15 10l5-3v10l-5-3z' })],
      screen: [h('path', { key: 'p1', d: 'M4 5h16v11H4zM9 20h6M12 16v4' })],
      bell: [h('path', { key: 'p1', d: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0' })],
      bellOff: [
        h('path', { key: 'p1', d: 'M6 16V11a6 6 0 0 1 9.5-4.9M18 16l1.5 2h-15M10 20a2 2 0 0 0 4 0M4 4l16 16' }),
      ],
      topo: [
        h('circle', { key: 'c1', cx: 5, cy: 12, r: 2 }),
        h('circle', { key: 'c2', cx: 12, cy: 5, r: 2 }),
        h('circle', { key: 'c3', cx: 12, cy: 19, r: 2 }),
        h('circle', { key: 'c4', cx: 19, cy: 12, r: 2 }),
        h('path', { key: 'p1', d: 'M6.8 11L10.2 6M6.8 13l3.4 5M13.8 6L17.2 11M13.8 18l3.4-5' }),
      ],
      clock: [
        h('circle', { key: 'c1', cx: 12, cy: 12, r: 9 }),
        h('path', { key: 'p1', d: 'M12 7v5l3 2' }),
      ],
      set: [
        h('path', { key: 'p1', d: 'M4 7h10M18 7h2M4 17h4M12 17h8' }),
        h('circle', { key: 'c1', cx: 16, cy: 7, r: 2 }),
        h('circle', { key: 'c2', cx: 10, cy: 17, r: 2 }),
      ],
      shield: [h('path', { key: 'p1', d: 'M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z' })],
      eye: [
        h('path', { key: 'p1', d: 'M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z' }),
        h('circle', { key: 'c1', cx: 12, cy: 12, r: 2.6 }),
      ],
      phone: [
        h('path', {
          key: 'p1',
          d: 'M6 4h3.5l1.5 4-2 1.5a11 11 0 0 0 5 5L15.5 13l4 1.5V18a2 2 0 0 1-2 2A15 15 0 0 1 4 6a2 2 0 0 1 2-2z',
        }),
      ],
      phoneOff: [
        h('path', {
          key: 'p1',
          d: 'M6 4h3.5l1.5 4-2 1.5a11 11 0 0 0 5 5L15.5 13l4 1.5V18a2 2 0 0 1-2 2A15 15 0 0 1 4 6a2 2 0 0 1 2-2zM4 4l16 16',
        }),
      ],
      stop: [h('rect', { key: 'r1', x: 7, y: 7, width: 10, height: 10, rx: 1.6 })],
      x: [h('path', { key: 'p1', d: 'M6 6l12 12M18 6L6 18' })],
      send: [h('path', { key: 'p1', d: 'M4 12l16-8-6 16-3-6z' })],
      chev: [h('path', { key: 'p1', d: 'M9 6l6 6-6 6' })],
      expand: [h('path', { key: 'p1', d: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7' })],
      folder: [h('path', { key: 'p1', d: 'M4 7h5l2 2h9v10H4z' })],
      check: [h('path', { key: 'p1', d: 'M5 12.5l4.5 4.5L19 7.5' })],
      message: [h('path', { key: 'p1', d: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-4 3v-3H6a2 2 0 0 1-2-2z' })],
      volume: [
        h('path', { key: 'p1', d: 'M5 9.5h3.5L13 5.5v13l-4.5-4H5z' }),
        h('path', { key: 'p2', d: 'M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12' }),
      ],
      volumeOff: [
        h('path', { key: 'p1', d: 'M5 9.5h3.5L13 5.5v13l-4.5-4H5z' }),
        h('path', { key: 'p2', d: 'M16.5 9.5l5 5M21.5 9.5l-5 5' }),
      ],
      refresh: [
        h('path', { key: 'p1', d: 'M20 12a8 8 0 1 1-2.3-5.6L20 9' }),
        h('path', { key: 'p2', d: 'M20 4v5h-5' }),
      ],
      pin: [
        h('path', { key: 'p1', d: 'M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7' }),
      ],
      play: [h('path', { key: 'p1', d: 'M7 5l12 7-12 7z' })],
      pause: [h('path', { key: 'p1', d: 'M8 5v14M16 5v14' })],
      file: [
        h('path', { key: 'p1', d: 'M6 3h8l4 4v14H6z' }),
        h('path', { key: 'p2', d: 'M14 3v4h4' }),
      ],
      quote: [
        h('path', { key: 'p1', d: 'M6 10h4v6H6zM14 10h4v6h-4zM10 10c0-2.5 1-4 3-5M18 10c0-2.5 1-4 3-5' }),
      ],
      copy: [
        h('rect', { key: 'r1', x: 9, y: 9, width: 11, height: 11, rx: 2 }),
        h('path', { key: 'p1', d: 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1' }),
      ],
      archive: [
        h('rect', { key: 'r1', x: 3, y: 4, width: 18, height: 4, rx: 1 }),
        h('path', { key: 'p1', d: 'M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4' }),
      ],
      alert: [
        h('path', { key: 'p1', d: 'M12 4l9 16H3zM12 10v4M12 17h.01' }),
      ],
    }

    /* M2-G2: Real React ErrorBoundary class in React runtimes; callable passthrough in minimal mockReact sandboxes without React.Component. */
    const AmadeusErrorBoundary =
      typeof React.Component === 'function'
        ? class AmadeusErrorBoundaryImpl extends React.Component {
            constructor(props) {
              super(props)
              this.state = { hasError: false, errorMessage: '' }
            }
            static getDerivedStateFromError(err) {
              return {
                hasError: true,
                errorMessage: err && err.message ? String(err.message) : String(err || '视图渲染异常'),
              }
            }
            componentDidCatch(err, info) {
              console.error('[Amadeus][ErrorBoundary]', (this.props && this.props.viewName) || 'display-view', err, info)
            }
            render() {
              const st = this.state || { hasError: false, errorMessage: '' }
              if (st.hasError) {
                const retry = () => this.setState({ hasError: false, errorMessage: '' })
                if (this.props && typeof this.props.renderFallback === 'function') {
                  try {
                    return this.props.renderFallback(st.errorMessage || '未知渲染错误', retry)
                  } catch (fbErr) {
                    console.error('[Amadeus][ErrorBoundary] renderFallback threw:', fbErr)
                  }
                }
                return h(
                  'div',
                  { className: 'ama-err-boundary', role: 'alert', 'data-amadeus-error-boundary': (this.props && this.props.viewName) || 'view' },
                  h('div', { className: 'ama-err-title' }, `${(this.props && this.props.title) || '当前子视图'}渲染出现异常（已局部隔离，不影响宿主窗口）`),
                  h('div', { className: 'ama-err-msg' }, st.errorMessage || '未知渲染错误'),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'ama-btn pri',
                      onClick: retry,
                    },
                    h(Icon, { name: 'refresh', size: 13 }),
                    '重试渲染',
                  ),
                )
              }
              return (this.props && this.props.children) || null
            }
          }
        : function AmadeusErrorBoundaryPassthrough(props) {
            return (props && props.children) || null
          }

    /* M2-G2: Pure ComfyUI Bezier curve & DSH 0.3.0-rc.2 native input reference/trigger/quote helpers. */
    function computeComfyBezierPath(x1, y1, x2, y2) {
      const dx = Math.max(36, Math.abs(x2 - x1) * 0.52)
      const c1x = Math.round((x1 + dx) * 10) / 10
      const c2x = Math.round((x2 - dx) * 10) / 10
      return `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`
    }

    function escapeSessionMentionLabel(raw) {
      return String(raw || '').replace(/[\\\]]/g, (m) => `\\${m}`).trim().slice(0, 64)
    }

    function formatSessionReferenceMention(sessionId, label) {
      const sid = String(sessionId || '').trim()
      if (!sid) return ''
      const cleanLabel = escapeSessionMentionLabel(label || sid.slice(0, 16)) || sid.slice(0, 16)
      return `@[${cleanLabel}](dsh-session:${sid})`
    }

    function extractDropReferences(dataTransfer, ctxFileDrag, sessionsList) {
      const inserted = []
      const imageFiles = []
      if (!dataTransfer) return { inserted, imageFiles }
      const safeGetData = (type) => {
        try {
          return typeof dataTransfer.getData === 'function' ? String(dataTransfer.getData(type) || '').trim() : ''
        } catch {
          return ''
        }
      }
      const sessions = Array.isArray(sessionsList) ? sessionsList : []
      /* 1. DSH native session drag: application/x-dsh-session -> @[label](dsh-session:<id>) */
      const sessionPayload = safeGetData('application/x-dsh-session')
      if (sessionPayload) {
        let sid = sessionPayload
        let label = ''
        if (sessionPayload.startsWith('{')) {
          try {
            const parsed = JSON.parse(sessionPayload)
            sid = String(parsed.sessionId || parsed.id || '').trim()
            label = String(parsed.label || parsed.title || '').trim()
          } catch {}
        }
        if (sid) {
          if (!label) {
            const hit = sessions.find((s) => s && s.sessionId === sid)
            label = (hit && hit.title) || sid.slice(0, 16)
          }
          inserted.push(formatSessionReferenceMention(sid, label))
        }
      }
      /* 2. DSH native file drag: application/x-dsh-file or ctx.fileDrag.read(dataTransfer) */
      let fileHandled = false
      if (ctxFileDrag && typeof ctxFileDrag.read === 'function') {
        try {
          const readVal = ctxFileDrag.read(dataTransfer)
          const items = Array.isArray(readVal) ? readVal : readVal ? [readVal] : []
          for (const item of items) {
            const p = typeof item === 'string' ? item : item && (item.path || item.uri || item.name)
            if (p && String(p).trim()) {
              inserted.push(`@"${String(p).trim()}"`)
              fileHandled = true
            }
          }
        } catch {}
      }
      const dshFilePayload = safeGetData('application/x-dsh-file')
      if (!fileHandled && dshFilePayload) {
        let filePath = dshFilePayload
        if (dshFilePayload.startsWith('{') || dshFilePayload.startsWith('[')) {
          try {
            const parsed = JSON.parse(dshFilePayload)
            const arr = Array.isArray(parsed) ? parsed : [parsed]
            for (const f of arr) {
              const p = typeof f === 'string' ? f : f && (f.path || f.uri || f.name)
              if (p && String(p).trim()) {
                inserted.push(`@"${String(p).trim()}"`)
                fileHandled = true
              }
            }
          } catch {}
        }
        if (!fileHandled && filePath) {
          inserted.push(`@"${filePath}"`)
          fileHandled = true
        }
      }
      /* 3. Right-sidebar resource drag: dsh-resource:... */
      const uriRaw = safeGetData('text/uri-list') || safeGetData('text/plain')
      if (uriRaw && uriRaw.startsWith('dsh-resource:')) {
        const uri = uriRaw.split(/\r?\n/)[0].trim()
        const tail = decodeURIComponent(uri.split('/').pop() || uri.slice('dsh-resource:'.length)).slice(0, 48)
        inserted.push(`@[${escapeSessionMentionLabel(tail || 'resource')}](${uri})`)
      } else if (uriRaw && uriRaw.startsWith('dsh-session:') && inserted.length === 0) {
        const sid = uriRaw.slice('dsh-session:'.length).trim()
        if (sid) inserted.push(formatSessionReferenceMention(sid, sid.slice(0, 16)))
      }
      /* 4. Native OS / browser files */
      const files = dataTransfer.files ? Array.from(dataTransfer.files) : []
      for (const f of files) {
        if (!f) continue
        if (f.type && String(f.type).startsWith('image/')) {
          imageFiles.push(f)
        } else if (!fileHandled) {
          const p = (f.path && String(f.path).trim()) || (f.name && String(f.name).trim())
          if (p) inserted.push(`@"${p}"`)
        }
      }
      return { inserted, imageFiles }
    }

    const AMADEUS_SLASH_COMMANDS = [
      { cmd: '/topology', label: '打开动态拓扑画布', desc: '在右侧栏查看/控制 ComfyUI 风格动态拓扑网络' },
      { cmd: '/cua', label: '打开 CUA 并行监控视窗', desc: '查看并行 Worker 电脑操作多标签与保安监控轮播' },
      { cmd: '/reports', label: '打开结构化完成报告', desc: '查看已完成的后台任务汇总与溯源链接' },
      { cmd: '/compact', label: '压缩当前会话上下文', desc: '触发 DSH 原生上下文压缩以释放预算' },
      { cmd: '/goal ', label: '设定长程 Goal 目标', desc: '启动或更新当前阶段目标驱动任务' },
      { cmd: '/stop', label: '立即急停并排干', desc: '触发 R-5 最高优先级打断与排干' },
      { cmd: '/mute', label: '静音语音播报', desc: '暂时关闭 TTS 发声（保留文字字幕）' },
      { cmd: '/unmute', label: '开启语音播报', desc: '恢复唯一 Speaker 语音输出' },
      { cmd: '/clear', label: '清空输入框', desc: '清除当前草稿与引用' },
    ]

    function parseInputTriggerQuery(text, cursorPos) {
      const s = String(text || '')
      const pos = typeof cursorPos === 'number' && cursorPos >= 0 && cursorPos <= s.length ? cursorPos : s.length
      const before = s.slice(0, pos)
      const slashMatch = before.match(/^(\/[a-zA-Z0-9_-]*)$/)
      if (slashMatch) {
        return { kind: 'slash', start: 0, end: pos, query: slashMatch[1].slice(1).toLowerCase() }
      }
      const atMatch = before.match(/(?:^|\s)(@[^\s@[\]()]*)$/)
      if (atMatch) {
        const token = atMatch[1]
        return { kind: 'at', start: pos - token.length, end: pos, query: token.slice(1).toLowerCase() }
      }
      return null
    }

    function formatQuotedMessage(role, content) {
      const clean = String(content || '').replace(/\r\n/g, '\n').trim().slice(0, 220)
      if (!clean) return ''
      const who = role === 'user' ? '你' : 'Amadeus'
      const lines = clean.split('\n').map((l) => `> ${l}`).join('\n')
      return `> [${who}]\n${lines}\n\n`
    }

    function Icon(props) {
      const name = (props && props.name) || 'mic'
      const size = (props && props.size) || 16
      return h(
        'svg',
        {
          className: `ama-ic${props && props.className ? ' ' + props.className : ''}`,
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        ICON_PATHS[name] || ICON_PATHS.mic,
      )
    }

    function AmadeusNavIcon(props) {
      return h(Icon, { name: 'mic', size: (props && props.size) || 18 })
    }

    /* Plan B′ (D5 · 2026-12-18): 4-Zone Minimal Subject Workbench + Attention Discipline + Honest One-Click Native Session Handoff.
     * Old cross-panel `rightbar.session` / `conversation.view` / `conversation.composer` slot mirroring is retired. */
    function resolveSpotlightTargetSessionId(st) {
      if (!st || typeof st !== 'object') return null
      if (st.mirrorFollowSpotlight === false && st.mirrorSessionId) {
        return st.mirrorSessionId
      }
      const spotlight = st.workspaceSpotlight || (st.serverState && st.serverState.workspaceSpotlight) || null
      if (spotlight && typeof spotlight === 'object') {
        if (spotlight.targetKind === 'session' && typeof spotlight.targetId === 'string' && spotlight.targetId) {
          return spotlight.targetId
        }
        if (typeof spotlight.targetSessionId === 'string' && spotlight.targetSessionId) {
          return spotlight.targetSessionId
        }
      }
      const firstApproval = Array.isArray(st.pendingApprovals) ? st.pendingApprovals.find((a) => a && a.sessionId) : null
      if (firstApproval && firstApproval.sessionId) return firstApproval.sessionId
      const firstQuestion = Array.isArray(st.pendingUserQuestions)
        ? st.pendingUserQuestions.find((q) => q && q.sessionId && q.status === 'pending')
        : null
      if (firstQuestion && firstQuestion.sessionId) return firstQuestion.sessionId
      if (st.inspectedSessionId) return st.inspectedSessionId
      if (st.activeSessionId) return st.activeSessionId
      if (st.serverState && st.serverState.nativeRouter && st.serverState.nativeRouter.sessionId) {
        return st.serverState.nativeRouter.sessionId
      }
      if (Array.isArray(st.sessions) && st.sessions[0] && st.sessions[0].id) {
        return st.sessions[0].id
      }
      return null
    }

    function resolvePlanBPrimeAttentionState(opts) {
      const currentView = (opts && opts.currentView) || 'workbench'
      const activeDrawer = (opts && opts.activeDrawer) || 'none'
      const pinnedView = opts && opts.pinnedView !== undefined ? opts.pinnedView : null
      const manualFocusLocked = Boolean(opts && opts.manualFocusLocked)
      const spotlightHint = (opts && opts.spotlightHint) || null
      /* GW attention != User UI attention: pinned/locked views are NEVER hijacked by ordinary GW spotlight shifts. */
      if (manualFocusLocked || pinnedView !== null) {
        return {
          nextView: currentView,
          nextDrawer: activeDrawer,
          hijacked: false,
          ignoredReason: 'manual-pin-active',
          notedTargetId: null,
        }
      }
      /* Even when unpinned, ordinary spotlight shifts never forcibly pop open expert drawers. */
      return {
        nextView: currentView,
        nextDrawer: activeDrawer,
        hijacked: false,
        ignoredReason: null,
        notedTargetId: spotlightHint && typeof spotlightHint.targetId === 'string' ? spotlightHint.targetId : null,
      }
    }

    function resolvePlanBPrimeOpenSession(sessionId, uiWorkspace, sessions, layout) {
      if (!sessionId || typeof sessionId !== 'string') {
        return {
          ok: false,
          mode: 'locator-only',
          sessionId: null,
          locatorText: '未指定目标会话 ID',
        }
      }
      try {
        if (uiWorkspace && typeof uiWorkspace.openSession === 'function') {
          uiWorkspace.openSession(sessionId)
          return { ok: true, mode: 'uiWorkspace.openSession', sessionId, locatorText: null }
        }
      } catch {}
      try {
        if (sessions && typeof sessions.select === 'function') {
          sessions.select(sessionId)
          if (layout && typeof layout.selectPanel === 'function') {
            layout.selectPanel(null)
          }
          return { ok: true, mode: 'sessions.select', sessionId, locatorText: null }
        }
      } catch {}
      return {
        ok: false,
        mode: 'locator-only',
        sessionId,
        locatorText: `当前宿主未公开一键跳转接口，请在 DSH 原生会话列表中打开会话：${sessionId}`,
      }
    }

    function PlanBZoneHost(props) {
      return typeof props.render === 'function' ? props.render() : null
    }

    function AmadeusPlanBPrimeWorkbench(props) {
      const stage = (props && props.stage) || {
        personaTitle: 'Amadeus',
        speaking: false,
        voiceCallActive: false,
        assistantText: '我在。',
        canBargeIn: false,
      }
      const decisions = Array.isArray(props && props.decisions) ? props.decisions : []
      const inProgress = Array.isArray(props && props.inProgress) ? props.inProgress : []
      const verifiedResults = Array.isArray(props && props.verifiedResults) ? props.verifiedResults : []
      const onOpenSession = props && typeof props.onOpenSession === 'function' ? props.onOpenSession : null
      const onControlAction = props && typeof props.onControlAction === 'function' ? props.onControlAction : null
      const onBargeIn = props && typeof props.onBargeIn === 'function' ? props.onBargeIn : null
      const spotlightHint = (props && props.spotlightHint) || null

      const [activeDrawer, setActiveDrawer] = React.useState('none')
      const [pinnedView, setPinnedView] = React.useState(null)
      const [controlReceipts, setControlReceipts] = React.useState({})
      const [sessionLocators, setSessionLocators] = React.useState({})

      const attentionState = resolvePlanBPrimeAttentionState({
        currentView: 'workbench',
        activeDrawer,
        pinnedView,
        manualFocusLocked: pinnedView !== null,
        spotlightHint,
      })

      const toggleDrawer = (drawerKind) => {
        setActiveDrawer((cur) => (cur === drawerKind ? 'none' : drawerKind))
      }

      const handleOpenSession = (sessionId) => {
        if (!sessionId) return
        if (!onOpenSession) {
          setSessionLocators((prev) => ({
            ...prev,
            [sessionId]: `请在 DSH 原生会话列表中打开会话：${sessionId}`,
          }))
          return
        }
        const res = onOpenSession(sessionId)
        if (res && res.ok === false && res.locatorText) {
          setSessionLocators((prev) => ({ ...prev, [sessionId]: res.locatorText }))
        }
      }

      const handleControl = async (item, action) => {
        if (!item || !item.id) return
        setControlReceipts((prev) => ({
          ...prev,
          [item.id]: { action, state: 'pending', text: `正在执行 ${action}...` },
        }))
        if (!onControlAction) {
          setControlReceipts((prev) => ({
            ...prev,
            [item.id]: { action, state: 'failed', text: '未连接后端控制处理器' },
          }))
          return
        }
        try {
          const res = await onControlAction(item, action)
          const states =
            res && Array.isArray(res.receipts)
              ? res.receipts.map((r) => (r && r.state ? String(r.state) : 'unknown')).filter(Boolean)
              : []
          if (res && res.ok === true) {
            setControlReceipts((prev) => ({
              ...prev,
              [item.id]: {
                action,
                state: 'applied',
                text: states.length > 0 ? states.join(' -> ') : 'control-applied',
              },
            }))
          } else {
            const errMsg = (res && (res.error || res.message)) || 'control-rejected'
            setControlReceipts((prev) => ({
              ...prev,
              [item.id]: {
                action,
                state: 'failed',
                text: `${errMsg}${states.length > 0 ? ` (${states.join(' -> ')})` : ''}`,
              },
            }))
          }
        } catch (err) {
          setControlReceipts((prev) => ({
            ...prev,
            [item.id]: {
              action,
              state: 'failed',
              text: err && err.message ? String(err.message) : 'control-error',
            },
          }))
        }
      }

      const renderStageBody = () => {
        if (props && typeof props.renderStageOverride === 'function') {
          return h(props.renderStageOverride, { stage })
        }
        return h(
          'div',
          { className: 'ama-pb-body' },
          h(
            'div',
            { className: 'ama-pb-row' },
            h('strong', null, stage.personaTitle || 'Amadeus'),
            h('span', { className: 'ama-tl-badge' }, stage.speaking ? '正在发言' : stage.voiceCallActive ? '语音在线' : '待命中'),
            stage.canBargeIn && onBargeIn
              ? h('button', { type: 'button', className: 'ama-btn dn', style: { padding: '2px 8px', fontSize: '0.78em' }, onClick: onBargeIn }, '打断发言')
              : null,
          ),
          h('div', { className: 'ama-pb-sub' }, stage.assistantText || '我在。'),
        )
      }

      const renderDecisionsBody = () => {
        if (props && typeof props.renderDecisionsOverride === 'function') {
          return h(props.renderDecisionsOverride, { decisions })
        }
        if (decisions.length === 0) {
          return h('div', { className: 'ama-pb-empty' }, '当前无待审批、待提问或冲突项。')
        }
        return h(
          'div',
          { className: 'ama-pb-list' },
          ...decisions.map((item, idx) =>
            h(
              'div',
              { key: item.id || `dec-${idx}`, className: 'ama-pb-card' },
              h(
                'div',
                { className: 'ama-pb-row' },
                h('span', { className: 'ama-tl-badge' }, item.kind === 'approval' ? '待审批' : item.kind === 'question' ? '待提问' : '冲突'),
                h('strong', { style: { flex: 1, minWidth: 0 } }, item.title || '待决定事项'),
                item.sessionId
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'ama-btn gh',
                        style: { padding: '2px 8px', fontSize: '0.76em' },
                        onClick: () => handleOpenSession(item.sessionId),
                      },
                      '进入原生会话',
                    )
                  : null,
              ),
              item.detail ? h('div', { className: 'ama-pb-sub' }, item.detail) : null,
              item.sessionId && sessionLocators[item.sessionId]
                ? h(
                    'div',
                    { className: 'ama-pb-locator', 'data-planb-session-locator': item.sessionId },
                    sessionLocators[item.sessionId],
                  )
                : null,
            ),
          ),
        )
      }

      const renderInProgressBody = () => {
        if (props && typeof props.renderInProgressOverride === 'function') {
          return h(props.renderInProgressOverride, { inProgress })
        }
        if (inProgress.length === 0) {
          return h('div', { className: 'ama-pb-empty' }, '当前无运行中的后台活动或常驻管线。')
        }
        return h(
          'div',
          { className: 'ama-pb-list' },
          ...inProgress.map((item, idx) => {
            const rcpt = controlReceipts[item.id] || null
            return h(
              'div',
              { key: item.id || `act-${idx}`, className: 'ama-pb-card' },
              h(
                'div',
                { className: 'ama-pb-row' },
                h('strong', { style: { flex: 1, minWidth: 0 } }, item.title || item.id),
                h('span', { className: 'ama-tl-badge' }, item.healthState || item.status || 'active'),
                item.sessionId
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'ama-btn gh',
                        style: { padding: '2px 8px', fontSize: '0.76em' },
                        onClick: () => handleOpenSession(item.sessionId),
                      },
                      '进入原生会话',
                    )
                  : null,
              ),
              item.canControl !== false
                ? h(
                    'div',
                    { className: 'ama-pb-acts' },
                    h('button', { type: 'button', className: 'ama-btn gh', style: { padding: '2px 8px', fontSize: '0.75em' }, onClick: () => void handleControl(item, 'pause') }, '暂停'),
                    h('button', { type: 'button', className: 'ama-btn gh', style: { padding: '2px 8px', fontSize: '0.75em' }, onClick: () => void handleControl(item, 'mute') }, '静音'),
                    h('button', { type: 'button', className: 'ama-btn gh', style: { padding: '2px 8px', fontSize: '0.75em' }, onClick: () => void handleControl(item, 'resume') }, '恢复'),
                    h('button', { type: 'button', className: 'ama-btn dn', style: { padding: '2px 8px', fontSize: '0.75em' }, onClick: () => void handleControl(item, 'stop') }, '急停'),
                  )
                : null,
              rcpt
                ? h(
                    'div',
                    {
                      className: `ama-pb-rcpt ${rcpt.state}`,
                      'data-control-receipt-state': rcpt.state,
                    },
                    `${rcpt.action}: ${rcpt.text}`,
                  )
                : null,
              item.sessionId && sessionLocators[item.sessionId]
                ? h(
                    'div',
                    { className: 'ama-pb-locator', 'data-planb-session-locator': item.sessionId },
                    sessionLocators[item.sessionId],
                  )
                : null,
            )
          }),
        )
      }

      const renderVerifiedResultsBody = () => {
        if (props && typeof props.renderResultsOverride === 'function') {
          return h(props.renderResultsOverride, { verifiedResults })
        }
        if (verifiedResults.length === 0) {
          return h('div', { className: 'ama-pb-empty' }, '暂无已核验的完成结果与证据。')
        }
        return h(
          'div',
          { className: 'ama-pb-list' },
          ...verifiedResults.map((rep, idx) =>
            h(
              'div',
              { key: rep.reportId || `res-${idx}`, className: 'ama-pb-card' },
              h(
                'div',
                { className: 'ama-pb-row' },
                h('strong', { style: { flex: 1, minWidth: 0 } }, rep.title || '完成报告'),
                h('span', { className: 'ama-tl-badge' }, rep.status || 'completed'),
                rep.sessionId
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'ama-btn gh',
                        style: { padding: '2px 8px', fontSize: '0.76em' },
                        onClick: () => handleOpenSession(rep.sessionId),
                      },
                      '进入原生会话',
                    )
                  : null,
              ),
              h('div', { className: 'ama-pb-sub' }, rep.summary || ''),
              rep.sessionId && sessionLocators[rep.sessionId]
                ? h(
                    'div',
                    { className: 'ama-pb-locator', 'data-planb-session-locator': rep.sessionId },
                    sessionLocators[rep.sessionId],
                  )
                : null,
            ),
          ),
        )
      }

      return h(
        'div',
        {
          className: 'ama-pb-root',
          'data-planb-workbench': 'true',
          'data-planb-drawer': activeDrawer,
          'data-planb-pinned': pinnedView !== null ? 'true' : 'false',
        },
        h(
          'div',
          { className: 'ama-pb-toolbar' },
          h(
            'button',
            {
              type: 'button',
              className: `ama-tl-badge${pinnedView !== null ? ' on' : ''}`,
              onClick: () => setPinnedView((cur) => (cur ? null : 'workbench')),
            },
            pinnedView !== null ? '已固定当前视图' : '固定当前视图',
          ),
          attentionState.ignoredReason === 'manual-pin-active' && spotlightHint
            ? h('span', { className: 'ama-pb-sub', 'data-planb-spotlight-deferred': 'true' }, '已按固定视图保护当前界面')
            : null,
          h('span', { style: { flex: 1 } }),
          h(
            'button',
            {
              type: 'button',
              className: `ama-tl-badge${activeDrawer === 'topology' ? ' on' : ''}`,
              onClick: () => toggleDrawer('topology'),
            },
            '拓扑画布',
          ),
          h(
            'button',
            {
              type: 'button',
              className: `ama-tl-badge${activeDrawer === 'cua' ? ' on' : ''}`,
              onClick: () => toggleDrawer('cua'),
            },
            'CUA 监控',
          ),
          h(
            'button',
            {
              type: 'button',
              className: `ama-tl-badge${activeDrawer === 'diagnostics' ? ' on' : ''}`,
              onClick: () => toggleDrawer('diagnostics'),
            },
            '诊断日志',
          ),
        ),
        h(
          'section',
          { className: 'ama-pb-zone', 'data-planb-zone': 'stage' },
          h('h4', { className: 'ama-pb-zh' }, '1. 日常交互与人格舞台'),
          h(AmadeusErrorBoundary, { viewName: 'planb-stage', title: '日常交互与人格舞台' }, h(PlanBZoneHost, { render: renderStageBody })),
        ),
        h(
          'section',
          { className: 'ama-pb-zone', 'data-planb-zone': 'decisions' },
          h('h4', { className: 'ama-pb-zh' }, `2. 需要你决定 (${decisions.length})`),
          h(AmadeusErrorBoundary, { viewName: 'planb-decisions', title: '需要你决定' }, h(PlanBZoneHost, { render: renderDecisionsBody })),
        ),
        h(
          'section',
          { className: 'ama-pb-zone', 'data-planb-zone': 'in-progress' },
          h('h4', { className: 'ama-pb-zh' }, `3. 正在进行 (${inProgress.length})`),
          h(AmadeusErrorBoundary, { viewName: 'planb-in-progress', title: '正在进行' }, h(PlanBZoneHost, { render: renderInProgressBody })),
        ),
        h(
          'section',
          { className: 'ama-pb-zone', 'data-planb-zone': 'verified-results' },
          h('h4', { className: 'ama-pb-zh' }, `4. 最近已核验结果与证据 (${verifiedResults.length})`),
          h(AmadeusErrorBoundary, { viewName: 'planb-verified-results', title: '最近已核验结果与证据' }, h(PlanBZoneHost, { render: renderVerifiedResultsBody })),
        ),
        activeDrawer !== 'none'
          ? h(
              'section',
              { className: 'ama-pb-drawer', 'data-planb-drawer-open': activeDrawer },
              h(
                'div',
                { className: 'ama-pb-row' },
                h(
                  'strong',
                  null,
                  activeDrawer === 'topology' ? '按需专业抽屉 · 拓扑画布' : activeDrawer === 'cua' ? '按需专业抽屉 · CUA 监控' : '按需专业抽屉 · 诊断日志',
                ),
                h('button', { type: 'button', className: 'ama-tl-badge', onClick: () => setActiveDrawer('none') }, '收起'),
              ),
              h(
                AmadeusErrorBoundary,
                { viewName: `planb-drawer-${activeDrawer}`, title: activeDrawer },
                activeDrawer === 'topology' && props && typeof props.renderTopologyDrawer === 'function'
                  ? props.renderTopologyDrawer()
                  : activeDrawer === 'cua' && props && typeof props.renderCuaDrawer === 'function'
                    ? props.renderCuaDrawer()
                    : activeDrawer === 'diagnostics' && props && typeof props.renderDiagnosticsDrawer === 'function'
                      ? props.renderDiagnosticsDrawer()
                      : h('div', { className: 'ama-pb-empty' }, `已按需展开 ${activeDrawer} 专业视图。`),
              ),
            )
          : null,
      )
    }

    const NATIVE_STYLE_CSS = `
.ama-root{
  --ama-canvas:var(--dsw-alias-bg-base,#F7F8FA);
  --ama-paper:var(--dsw-alias-bg-layer-1,#FFFFFF);
  --ama-soft:var(--dsw-alias-bg-layer-2,#F1F3F7);
  --ama-ink:var(--dsw-alias-label-primary,#0F172A);
  --ama-ink2:var(--dsw-alias-label-secondary,#475569);
  --ama-ink3:var(--dsw-alias-label-tertiary,#64748B);
  --ama-ink4:var(--dsw-alias-label-caption,#94A3B8);
  --ama-line:var(--dsw-alias-border-l2,rgba(15,23,42,.07));
  --ama-line2:var(--dsw-alias-border-l1,rgba(15,23,42,.045));
  --ama-blue:var(--dsw-alias-brand-primary,#4D6BFE);
  --ama-blue-s:rgba(77,107,254,.09);
  --ama-blue-b:rgba(77,107,254,.22);
  --ama-amber:#A8721A;
  --ama-amber-s:rgba(168,114,26,.10);
  --ama-emerald:var(--dsw-alias-hovercard-state-done,#2C7A68);
  --ama-emerald-s:rgba(44,122,104,.10);
  --ama-coral:var(--dsw-alias-hovercard-state-error,#BE4C3B);
  --ama-coral-s:rgba(190,76,59,.10);
  --ama-sh:0 1px 2px rgba(15,23,42,.035),0 10px 30px -14px rgba(15,23,42,.11);
  --ama-sh2:0 1px 2px rgba(15,23,42,.04),0 18px 44px -18px rgba(15,23,42,.18);
  --ama-sans:var(--dsh-font-family-text,"PingFang SC","Microsoft YaHei UI","Microsoft YaHei","Hiragino Sans GB",system-ui,-apple-system,"Segoe UI",sans-serif);
  --ama-serif:"Songti SC","Source Han Serif SC","Noto Serif CJK SC","SimSun",Georgia,serif;
  --ama-mono:var(--dsh-font-family-code,var(--dsw-font-mono,"Cascadia Mono",Consolas,"SF Mono",ui-monospace,monospace));
  --ama-font-base:var(--dsh-content-font-size,14px);
  --ama-font-code:var(--dsh-code-font-size,calc(var(--ama-font-base) * 0.86));
  --ama-out:cubic-bezier(.16,1,.3,1);
  --ama-spring:cubic-bezier(.22,1.18,.32,1);
  font-family:var(--ama-sans);
  color:var(--ama-ink);
  background:var(--ama-canvas);
  font-size:var(--ama-font-base);
  line-height:1.6;
  -webkit-font-smoothing:antialiased;
  position:relative;
  display:grid;
  grid-template-rows:auto auto minmax(0,1fr) auto;
  grid-template-columns:380px minmax(0,1fr);
  width:100%;
  height:100%;
  overflow:hidden;
}
.ama-root.f-sidebar,.ama-root.f-ambient-open{
  grid-template-rows:auto auto auto minmax(0,1fr) auto;
  grid-template-columns:minmax(0,1fr);
}
.ama-root *{box-sizing:border-box}
.ama-root button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer}
.ama-num{font-variant-numeric:tabular-nums;font-feature-settings:"tnum"}
.ama-ic{flex:none;display:inline-block}
.ama-top{grid-column:1/-1;display:flex;align-items:center;gap:12px;padding:14px 22px 10px}
.f-sidebar .ama-top,.f-ambient-open .ama-top{padding:10px 14px 8px}
.ama-wm{display:flex;align-items:baseline;gap:8px}
.ama-wm b{font-size:1.07em;font-weight:600;letter-spacing:.01em}
.ama-wm span{font-size:.86em;color:var(--ama-ink3)}
.f-sidebar .ama-wm span,.f-ambient-open .ama-wm span{display:none}
.ama-st{display:inline-flex;align-items:center;gap:7px;font-size:.86em;color:var(--ama-ink2);padding:3px 10px;border-radius:999px;background:var(--ama-soft)}
.ama-st i{width:6px;height:6px;border-radius:50%;background:var(--ama-ink4);transition:background .3s var(--ama-out)}
.ama-st.listen i{background:var(--ama-emerald)}
.ama-st.speak i,.ama-st.overlap i{background:var(--ama-blue)}
.ama-st.yield i{background:var(--ama-coral)}
.ama-avslot{display:flex;gap:6px;flex-wrap:wrap}
.ama-avp{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;background:var(--ama-blue-s);color:var(--ama-blue);font-size:.82em}
.ama-sp{flex:1}
.ama-cap{display:flex;align-items:center;gap:2px}
.ama-sep{width:1px;height:16px;background:var(--ama-line);margin:0 6px}
.ama-ib{width:30px;height:30px;border-radius:7px;display:inline-grid;place-items:center;color:var(--ama-ink3);transition:background .18s var(--ama-out),color .18s var(--ama-out)}
.ama-ib:hover{background:var(--ama-soft);color:var(--ama-ink)}
.ama-ib.on{background:var(--ama-ink);color:var(--ama-paper)}
.ama-ib.dn{color:var(--ama-coral)}
.ama-ib.dn:hover{background:var(--ama-coral-s);color:var(--ama-coral)}
.ama-ib.perm{width:auto;padding:0 9px;display:inline-flex;align-items:center;gap:6px;font-size:.86em;color:var(--ama-ink2)}
.ama-perm-select{height:28px;max-width:168px;padding:0 8px;border-radius:7px;border:1px solid var(--ama-line);background:var(--ama-soft);color:var(--ama-ink2);font-size:.86em;outline:none;cursor:pointer}
.ama-perm-select:hover{border-color:var(--ama-blue-b);color:var(--ama-ink)}
.ama-ribbon{grid-column:1/-1;position:relative;display:flex;align-items:flex-start;gap:8px;padding:0 22px 10px;overflow:visible}
.f-sidebar .ama-ribbon,.f-ambient-open .ama-ribbon{padding:0 14px 8px;flex-wrap:wrap}
.ama-ribbon-track{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:6px;min-width:0;flex:1;max-height:112px;overflow:hidden}
.f-sidebar .ama-ribbon-track,.f-ambient-open .ama-ribbon-track{grid-template-columns:repeat(auto-fill,minmax(136px,1fr));max-height:84px}
.ama-task-card{position:relative;display:flex;flex-direction:column;gap:4px;padding:6px 10px;border-radius:10px;border:1px solid var(--ama-line);background:var(--ama-paper);text-align:left;min-width:0;transition:border-color .18s var(--ama-out),background .18s var(--ama-out),box-shadow .18s var(--ama-out);cursor:pointer}
.ama-task-card:hover,.ama-task-card.active{border-color:var(--ama-blue-b);background:var(--ama-soft);box-shadow:0 2px 8px -4px rgba(15,23,42,.12)}
.ama-task-hd{display:flex;align-items:center;gap:6px;min-width:0}
.ama-task-dot{width:6px;height:6px;flex:none;border-radius:50%;background:var(--ama-emerald)}
.ama-task-card.warn .ama-task-dot{background:var(--ama-coral)}
.ama-task-card.done .ama-task-dot{background:var(--ama-ink4)}
.ama-task-title{flex:1;min-width:0;font-size:.86em;font-weight:500;color:var(--ama-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ama-task-close{flex:none;width:18px;height:18px;border-radius:5px;display:inline-grid;place-items:center;color:var(--ama-ink4);opacity:0;transition:opacity .15s var(--ama-out),background .15s var(--ama-out),color .15s var(--ama-out)}
.ama-task-card:hover .ama-task-close,.ama-task-close:focus-visible{opacity:1}
.ama-task-close:hover{background:var(--ama-coral-s);color:var(--ama-coral)}
.ama-task-meta{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:.75em;color:var(--ama-ink3)}
.ama-task-prog{flex:1;height:3px;border-radius:999px;background:var(--ama-line);overflow:hidden}
.ama-task-prog i{display:block;height:100%;border-radius:999px;background:var(--ama-blue);transition:width .25s var(--ama-out)}
.ama-task-card.done .ama-task-prog i{background:var(--ama-emerald)}
.ama-task-card.warn .ama-task-prog i{background:var(--ama-coral)}
.ama-tl-drawer{position:absolute;top:0;bottom:0;right:0;width:392px;max-width:94%;z-index:28;background:var(--ama-paper);border-left:1px solid var(--ama-line);box-shadow:var(--ama-sh2);display:flex;flex-direction:column;animation:amaSheetIn .26s var(--ama-out) both}
.ama-tl-drawer-hd{display:flex;align-items:center;gap:8px;padding:13px 16px 10px;border-bottom:1px solid var(--ama-line2)}
.ama-tl-drawer-bd{flex:1;overflow:auto;padding:12px 16px 20px;display:flex;flex-direction:column;gap:8px}
.ama-rb{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-size:.86em;color:var(--ama-ink3);white-space:nowrap;max-width:190px;overflow:hidden;text-overflow:ellipsis;transition:background .2s var(--ama-out),color .2s var(--ama-out)}
.ama-rb:hover,.ama-rb.active{background:var(--ama-soft);color:var(--ama-ink)}
.ama-rb i{width:5px;height:5px;flex:none;border-radius:50%;background:var(--ama-emerald)}
.ama-rb.warn i{background:var(--ama-coral)}
.ama-rb.done i{background:var(--ama-ink4)}
.ama-ribbon-overflow{flex:none;align-self:center;display:inline-flex;align-items:center;gap:4px;padding:5px 10px;border-radius:999px;border:1px solid var(--ama-line);background:var(--ama-paper);color:var(--ama-ink2);font-size:.82em;white-space:nowrap}
.ama-ribbon-overflow:hover{background:var(--ama-soft);color:var(--ama-ink)}
.ama-overflow-pop{position:absolute;top:100%;right:22px;z-index:26;width:300px;max-height:260px;overflow:auto;padding:8px;border-radius:12px;border:1px solid var(--ama-line);background:var(--ama-paper);box-shadow:var(--ama-sh2);display:flex;flex-direction:column;gap:4px}
.ama-overflow-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:8px;font-size:.86em;color:var(--ama-ink2);text-align:left}
.ama-overflow-row:hover{background:var(--ama-soft);color:var(--ama-ink)}
.ama-stage{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:8px 24px 16px;min-height:0;overflow:hidden}
.f-sidebar .ama-stage,.f-ambient-open .ama-stage{display:grid;grid-template-columns:116px minmax(0,1fr);align-items:center;column-gap:12px;padding:4px 14px 8px}
.ama-glow-bg{position:absolute;inset:0;pointer-events:none;background:
  radial-gradient(62% 52% at 50% 42%,color-mix(in srgb,var(--ama-blue) 18%,transparent) 0%,color-mix(in srgb,var(--ama-blue) 7%,transparent) 42%,transparent 74%),
  radial-gradient(50% 40% at 50% 62%,color-mix(in srgb,var(--ama-emerald) 11%,transparent) 0%,transparent 70%),
  linear-gradient(180deg,transparent 62%,color-mix(in srgb,var(--ama-canvas) 92%,transparent) 100%);
  opacity:.82;transform:scale(1);transition:opacity .45s var(--ama-out),transform .6s var(--ama-out)}
.ama-stage.speaking .ama-glow-bg{opacity:1;transform:scale(1.045)}
.ama-pet-fallback{position:fixed;right:24px;bottom:24px;z-index:48;width:320px;height:420px;border-radius:18px;background:transparent;display:flex;flex-direction:column;justify-content:flex-end;pointer-events:auto;resize:both;overflow:hidden}
.ama-pet-fallback-hover{position:absolute;top:8px;right:8px;display:flex;gap:6px;opacity:0;transition:opacity .2s ease;z-index:10}
.ama-pet-fallback:hover .ama-pet-fallback-hover{opacity:1}
.ama-pet-fallback-dock{position:relative;z-index:8;margin:0 10px 10px;padding:8px 10px;border-radius:12px;background:color-mix(in srgb,var(--ama-paper) 84%,transparent);backdrop-filter:blur(12px);border:1px solid var(--ama-line);box-shadow:var(--ama-sh)}
.ama-fig{position:relative;width:270px;height:320px;display:flex;align-items:center;justify-content:center;background:transparent}
.f-sidebar .ama-fig,.f-ambient-open .ama-fig{width:112px;height:132px}
.ama-wave{width:280px;height:42px;margin-top:4px;overflow:visible}
.f-sidebar .ama-wave,.f-ambient-open .ama-wave{width:100%;height:28px;margin-top:0}
.ama-wave path{fill:none;stroke-width:1.25;stroke-linecap:round}
.ama-wave .wu{stroke:var(--ama-ink3)}
.ama-wave .wa{stroke:var(--ama-ink4);transition:stroke .25s var(--ama-out)}
.ama-stage.speaking .ama-wave .wa{stroke:var(--ama-blue)}
.ama-desk{position:relative;min-width:0;min-height:0;overflow:auto;padding:8px 24px 20px 8px}
.f-sidebar .ama-desk,.f-ambient-open .ama-desk{padding:4px 14px 12px}
.ama-empty{height:100%;display:flex;flex-direction:column;justify-content:center;padding-left:24px;max-width:520px}
.f-sidebar .ama-empty,.f-ambient-open .ama-empty{padding-left:4px;justify-content:flex-start;padding-top:8px}
.ama-empty h2{margin:0 0 10px;font-family:var(--ama-serif);font-size:1.93em;font-weight:400;line-height:1.5;letter-spacing:.01em}
.f-sidebar .ama-empty h2,.f-ambient-open .ama-empty h2{font-size:1.5em}
.ama-empty p{margin:0 0 6px;color:var(--ama-ink3);font-size:.96em}
.ama-sheet{background:var(--ama-paper);border:1px solid var(--ama-line);border-radius:14px;box-shadow:var(--ama-sh);padding:18px 20px;margin-bottom:12px;animation:amaSheetIn .52s var(--ama-spring) both}
.ama-sheet h3{margin:0 0 6px;font-family:var(--ama-serif);font-size:1.36em;font-weight:400}
.ama-tl-list{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.ama-tl-item{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border-radius:10px;border:1px solid var(--ama-line2);background:var(--ama-canvas);font-size:.89em}
.ama-tl-item:hover{border-color:var(--ama-blue-b)}
.ama-tl-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ama-tl-badge{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:.79em;background:var(--ama-soft);color:var(--ama-ink2)}
.ama-tl-details{font-size:.82em;color:var(--ama-ink3)}
.ama-tl-details summary{cursor:pointer;user-select:none;color:var(--ama-ink3)}
.ama-tl-details pre{margin:6px 0 0;padding:8px;border-radius:7px;background:var(--ama-paper);border:1px solid var(--ama-line2);white-space:pre-wrap;word-break:break-word;font-family:var(--ama-mono);font-size:var(--ama-font-code);color:var(--ama-ink2)}
.ama-conv-drawer{background:var(--ama-paper);border:1px solid var(--ama-line);border-radius:12px;padding:12px 14px;margin-bottom:12px}
.ama-conv-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;font-size:.89em;font-weight:600;color:var(--ama-ink2)}
.ama-conv-list{display:flex;flex-direction:column;gap:6px;max-height:240px;overflow:auto}
.ama-conv-row{display:grid;grid-template-columns:54px minmax(0,1fr);gap:8px;padding:5px 6px;border-radius:8px;font-size:.89em;line-height:1.55}
.ama-conv-row>div{white-space:pre-wrap;word-break:break-word}
.ama-conv-row:hover{background:var(--ama-soft)}
.ama-conv-role{font-size:.79em;color:var(--ama-ink4);padding-top:2px}
.ama-approval-bar{margin-bottom:10px;border:1px solid var(--ama-line);border-radius:12px;background:var(--ama-canvas);padding:10px 12px;box-shadow:var(--ama-sh)}
.ama-approval-hd{display:flex;align-items:center;gap:8px;font-size:.86em;color:var(--ama-ink2);margin-bottom:6px;flex-wrap:wrap}
.ama-approval-pill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:.79em;background:var(--ama-soft);color:var(--ama-ink2);border:1px solid var(--ama-line2)}
.ama-approval-title{margin:0 0 6px;font-size:.93em;font-weight:600;color:var(--ama-ink);line-height:1.45}
.ama-approval-iso{display:flex;gap:6px;align-items:center;padding:5px 8px;border-radius:7px;background:var(--ama-emerald-s);color:var(--ama-emerald);font-size:.82em;margin-top:6px}
.ama-approval-acts{display:flex;align-items:center;gap:7px;margin-top:8px;flex-wrap:wrap}
.ama-btn{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:7px;font-size:.89em;transition:all .2s var(--ama-out)}
.ama-btn.pri{background:var(--ama-blue);color:#fff}
.ama-btn.gh{color:var(--ama-ink2);border:1px solid var(--ama-line)}
.ama-btn.gh:hover{background:var(--ama-soft);color:var(--ama-ink)}
.ama-btn.dn{color:var(--ama-coral);border:1px solid var(--ama-coral-s)}
.ama-btn.dn:hover{background:var(--ama-coral-s)}
.ama-sub{grid-column:1/-1;display:flex;flex-direction:column;max-height:42vh;min-height:0;overflow:hidden;padding:12px 22px 14px;border-top:1px solid var(--ama-line);background:var(--ama-paper)}
.f-sidebar .ama-sub,.f-ambient-open .ama-sub{padding:10px 14px 12px}
#cards{flex-shrink:0;max-height:min(22vh,200px);overflow-y:auto;overscroll-behavior:contain}
.ama-qcard{margin-bottom:10px;border:1px solid var(--ama-line);border-radius:12px;background:var(--ama-canvas);padding:10px 12px;box-shadow:var(--ama-sh)}
.ama-q-item{margin-top:6px;padding-top:6px;border-top:1px dashed var(--ama-line2)}
.ama-q-item:first-of-type{margin-top:4px;padding-top:0;border-top:0}
.ama-q-opts{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.ama-q-opt{display:inline-flex;flex-direction:column;align-items:flex-start;gap:2px;padding:5px 10px;border-radius:8px;border:1px solid var(--ama-line);background:var(--ama-paper);color:var(--ama-ink2);font-size:.86em;cursor:pointer;text-align:left;transition:all .15s var(--ama-out)}
.ama-q-opt:hover{border-color:var(--ama-blue);color:var(--ama-ink)}
.ama-q-opt.sel{border-color:var(--ama-blue);background:var(--ama-blue-s,rgba(37,99,235,.08));color:var(--ama-blue);font-weight:600}
.ama-q-opt small{font-size:.82em;font-weight:400;color:var(--ama-ink4)}
.ama-md{display:flex;flex-direction:column;gap:4px;min-width:0;word-break:break-word}
.ama-md p{margin:0;white-space:pre-wrap}
.ama-md h1,.ama-md h2,.ama-md h3,.ama-md h4{margin:4px 0 2px;font-weight:600;color:var(--ama-ink);line-height:1.35}
.ama-md h1{font-size:1.08em}.ama-md h2{font-size:1.03em}.ama-md h3,.ama-md h4{font-size:.98em}
.ama-md ul,.ama-md ol{margin:2px 0;padding-left:18px}
.ama-md li{margin:1px 0}
.ama-md code{padding:1px 5px;border-radius:5px;background:var(--ama-soft);font-family:var(--ama-mono);font-size:.88em}
.ama-md pre{margin:4px 0;padding:8px 10px;border-radius:8px;background:var(--ama-soft);border:1px solid var(--ama-line2);overflow-x:auto;font-family:var(--ama-mono);font-size:.84em;line-height:1.45}
.ama-md pre code{padding:0;background:none}
.ama-md a{color:var(--ama-blue);text-decoration:underline;text-underline-offset:2px}
.ama-md blockquote{margin:3px 0;padding:2px 10px;border-left:2px solid var(--ama-line);color:var(--ama-ink3)}
.ama-tracks{display:grid;gap:5px;min-height:44px;max-height:min(28vh,240px);overflow-y:auto;overscroll-behavior:contain;margin-bottom:8px;padding-right:4px}
.ama-tr{display:grid;grid-template-columns:56px minmax(0,1fr);gap:10px;align-items:baseline;font-size:.96em;line-height:1.6}
.ama-tr .w{font-size:.79em;color:var(--ama-ink4);letter-spacing:.06em}
.ama-tr .x{white-space:pre-wrap;word-break:break-word;min-width:0}
.ama-tr .gh{color:var(--ama-ink4)}
.ama-tr .cutmark{display:inline-flex;align-items:center;gap:6px;margin:0 8px;padding:0 8px;border-left:1px solid var(--ama-coral);color:var(--ama-coral);font-size:.82em}
.ama-tr .ghost{color:var(--ama-ink4);text-decoration:line-through;text-decoration-color:var(--ama-line)}
.ama-bar{display:flex;align-items:center;gap:10px;flex-shrink:0}
.ama-bar input{flex:1;min-width:0;border:0;outline:0;background:none;font:inherit;font-size:1em;color:var(--ama-ink)}
.ama-bar input::placeholder{color:var(--ama-ink4)}
.ama-insp{position:absolute;top:0;bottom:0;right:0;width:430px;max-width:94%;z-index:30;background:var(--ama-paper);border-left:1px solid var(--ama-line);box-shadow:var(--ama-sh2);display:flex;flex-direction:column}
.ama-insp-hd{display:flex;align-items:center;gap:8px;padding:12px 14px 10px;border-bottom:1px solid var(--ama-line2)}
.ama-insp-bd{flex:1;overflow:auto;padding:12px 14px 20px;font-size:.86em}
.ama-insp-bd h4{margin:14px 0 6px;font-size:.79em;letter-spacing:.08em;color:var(--ama-ink4);font-weight:600}
.ama-insp-bd h4:first-child{margin-top:0}
.ama-disp-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:6px 10px;border-bottom:1px solid var(--ama-line2);background:var(--ama-soft)}
.ama-disp-tab{flex:1 1 auto;display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:5px 7px;border-radius:7px;border:1px solid transparent;background:transparent;color:var(--ama-ink2);font-size:.78em;font-weight:500;cursor:pointer;white-space:nowrap}
.ama-disp-tab.on{background:var(--ama-paper);color:var(--ama-ink);border-color:var(--ama-line);box-shadow:0 1px 3px rgba(15,23,42,.08)}
.ama-disp-dot{width:7px;height:7px;border-radius:50%;background:var(--ama-coral);flex:none}
.ama-spot-bar{display:flex;align-items:center;gap:6px;padding:6px 10px;border-bottom:1px solid var(--ama-line2);background:var(--ama-paper);font-size:.78em;flex-wrap:wrap}
.ama-spot-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:999px;background:rgba(77,107,254,.12);color:var(--dsw-alias-brand-primary,#4d6bfe);font-weight:600;font-size:.92em}
.ama-spot-sel{flex:1 1 130px;min-width:110px;padding:3px 6px;border-radius:6px;border:1px solid var(--ama-line);background:var(--ama-soft);color:var(--ama-ink);font-size:.95em}
.ama-pb-root{display:flex;flex-direction:column;gap:10px;padding:12px;overflow:auto;flex:1;min-height:0}
.ama-pb-toolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-bottom:6px;border-bottom:1px solid var(--ama-line)}
.ama-pb-zone{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:10px;border:1px solid var(--ama-line);background:var(--ama-paper)}
.ama-pb-zh{margin:0;font-size:.9em;font-weight:600;color:var(--ama-ink)}
.ama-pb-list{display:flex;flex-direction:column;gap:6px}
.ama-pb-card{display:flex;flex-direction:column;gap:5px;padding:8px 10px;border-radius:8px;border:1px solid var(--ama-line);background:var(--ama-soft)}
.ama-pb-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ama-pb-sub{font-size:.86em;color:var(--ama-ink2);word-break:break-word}
.ama-pb-empty{font-size:.86em;color:var(--ama-ink4);padding:4px 0}
.ama-pb-acts{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.ama-pb-rcpt{font-size:.82em;padding:3px 7px;border-radius:6px;border:1px solid var(--ama-line)}
.ama-pb-rcpt.applied{color:var(--ama-emerald);background:var(--ama-emerald-s)}
.ama-pb-rcpt.failed{color:var(--ama-coral);background:var(--ama-coral-s)}
.ama-pb-rcpt.pending{color:var(--ama-amber);background:var(--ama-amber-s)}
.ama-pb-locator{font-size:.82em;color:var(--ama-amber);background:var(--ama-amber-s);padding:4px 8px;border-radius:6px}
.ama-pb-drawer{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;border:1px solid var(--ama-blue-b);background:var(--ama-paper)}
.ama-err-boundary{padding:14px;margin:10px;border-radius:10px;border:1px solid rgba(220,38,38,.35);background:rgba(220,38,38,.06);display:flex;flex-direction:column;gap:8px}
.ama-err-title{font-weight:600;font-size:.88em;color:var(--ama-coral,#dc2626)}
.ama-err-msg{font-size:.8em;color:var(--ama-ink2);word-break:break-word;font-family:monospace}
.ama-comfy-wrap{position:relative;border-radius:10px;border:1px solid var(--ama-line);background:var(--ama-soft);overflow:auto;min-height:220px;max-height:320px;margin-bottom:10px}
.ama-comfy-stage{position:relative;min-width:540px;min-height:220px}
.ama-comfy-svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.ama-comfy-edge-direct{fill:none;stroke:var(--dsw-alias-brand-primary,#4d6bfe);stroke-width:2;opacity:.85}
.ama-comfy-edge-ws{fill:none;stroke:#d97706;stroke-width:1.8;stroke-dasharray:5 4;opacity:.85}
.ama-comfy-edge-pulse{stroke-width:2.8;opacity:1}
.ama-comfy-node{position:absolute;width:152px;padding:7px 9px;border-radius:9px;border:1px solid var(--ama-line);background:var(--ama-paper);box-shadow:0 2px 8px rgba(15,23,42,.07);cursor:pointer;text-align:left;display:flex;flex-direction:column;gap:4px}
.ama-comfy-node.sel{border-color:var(--dsw-alias-brand-primary,#4d6bfe);box-shadow:0 0 0 2px rgba(77,107,254,.2)}
.ama-comfy-node.cat-input-channel{border-left:3px solid #0284c7}
.ama-comfy-node.cat-processing{border-left:3px solid var(--dsw-alias-brand-primary,#4d6bfe)}
.ama-comfy-node.cat-output-channel{border-left:3px solid #16a34a}
.ama-comfy-ports{display:flex;justify-content:space-between;align-items:center;font-size:.7em;color:var(--ama-ink4);gap:4px}
.ama-comfy-port{display:inline-flex;align-items:center;gap:3px}
.ama-comfy-port i{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary,#4d6bfe);display:inline-block}
.ama-cua-tabs{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:8px}
.ama-cua-tab{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:999px;border:1px solid var(--ama-line);background:var(--ama-soft);color:var(--ama-ink2);font-size:.8em;cursor:pointer}
.ama-cua-tab.on{background:var(--ama-paper);color:var(--ama-ink);border-color:var(--dsw-alias-brand-primary,#4d6bfe);font-weight:600}
.ama-cua-tab.alert{border-color:#dc2626;background:rgba(220,38,38,.09);color:#b91c1c}
.ama-cua-stage{border-radius:10px;border:1px solid var(--ama-line);background:#0f172a;color:#e2e8f0;min-height:175px;display:flex;flex-direction:column;align-items:center;justify-content:center;overflow:hidden;position:relative;margin-bottom:8px}
.ama-cua-stage img{width:100%;height:auto;max-height:240px;object-fit:contain;display:block}
.ama-cua-badge{position:absolute;top:7px;left:7px;padding:2px 7px;border-radius:999px;font-size:.72em;background:rgba(15,23,42,.78);color:#f8fafc;border:1px solid rgba(255,255,255,.16)}
.ama-rep-card{padding:9px 10px;border-radius:9px;border:1px solid var(--ama-line);background:var(--ama-soft);display:flex;flex-direction:column;gap:6px;margin-bottom:8px}
.ama-rep-card.unread{border-left:3px solid var(--dsw-alias-brand-primary,#4d6bfe);background:var(--ama-paper)}
.ama-rep-links{display:flex;flex-wrap:wrap;gap:5px}
.ama-bar-wrap{position:relative;flex-shrink:0}
.ama-bar.drag-over{outline:2px dashed var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:3px;border-radius:10px;background:rgba(77,107,254,.05)}
.ama-trigger-pop{position:absolute;left:0;right:0;bottom:calc(100% + 8px);max-height:220px;overflow:auto;border-radius:10px;border:1px solid var(--ama-line);background:var(--ama-paper);box-shadow:var(--ama-sh2);padding:5px;z-index:40;display:flex;flex-direction:column;gap:2px}
.ama-trigger-item{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:6px 8px;border:0;border-radius:7px;background:transparent;color:var(--ama-ink);text-align:left;cursor:pointer;font-size:.84em}
.ama-trigger-item:hover,.ama-trigger-item.sel{background:var(--ama-soft)}
.ama-conv-acts{display:inline-flex;gap:4px;margin-left:8px;opacity:.75}
.ama-conv-acts button{border:0;background:transparent;color:var(--ama-ink3);cursor:pointer;padding:1px 4px;border-radius:4px;font-size:.78em;display:inline-flex;align-items:center;gap:2px}
.ama-conv-acts button:hover{background:var(--ama-soft);color:var(--ama-ink)}
.ama-kv{display:grid;grid-template-columns:92px 1fr;gap:5px 10px;margin:0}
.ama-kv dt{color:var(--ama-ink4)}
.ama-kv dd{margin:0;color:var(--ama-ink2)}
.ama-capsule{position:fixed;right:24px;bottom:24px;z-index:45}
.ama-cap-btn{width:56px;height:56px;border-radius:28px;background:var(--dsw-alias-bg-layer-1,#FFFFFF);border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.08));box-shadow:0 12px 32px -12px rgba(15,23,42,.24);display:flex;align-items:center;justify-content:center;position:relative;cursor:pointer}
.ama-cap-ring{position:absolute;inset:9px;border-radius:50%;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1));animation:amaBr 3.4s linear infinite}
.ama-cap-dot{width:9px;height:9px;border-radius:50%;background:var(--dsw-alias-hovercard-state-done,#2C7A68);animation:amaBr 3.4s linear infinite}
.ama-cap-dot.amber{background:#A8721A}
.ama-cap-badge{position:absolute;top:9px;right:11px;width:6px;height:6px;border-radius:50%;background:#A8721A}
.ama-float-win{width:384px;height:min(600px,calc(100vh - 96px));border-radius:18px;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.09));box-shadow:0 20px 52px -18px rgba(15,23,42,.28)}
@keyframes amaBr{0%,100%{transform:scale(1);opacity:.9}50%{transform:scale(1.45);opacity:.38}}
@keyframes amaSheetIn{from{opacity:0;transform:translateY(12px) scale(.985)}to{opacity:1;transform:none}}
@keyframes amaCardIn{from{opacity:0;transform:translateY(16px) scale(.97)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.ama-root *,.ama-capsule *{animation:none!important;transition:none!important}}
`

    function ensureNativeStyles() {
      if (typeof document === 'undefined' || !document.head) return
      if (document.getElementById(STYLE_ID)) return
      const styleEl = document.createElement('style')
      styleEl.id = STYLE_ID
      styleEl.textContent = NATIVE_STYLE_CSS
      document.head.appendChild(styleEl)
    }

    const loadedScripts = new Map()
    function loadVendorScriptOnce(src) {
      if (loadedScripts.has(src)) return loadedScripts.get(src)
      const p = new Promise((resolve, reject) => {
        if (typeof document === 'undefined' || !document.head) {
          resolve()
          return
        }
        const s = document.createElement('script')
        s.src = src
        s.async = false
        s.onload = () => resolve()
        s.onerror = () => reject(new Error(`Failed to load ${src}`))
        document.head.appendChild(s)
      })
      loadedScripts.set(src, p)
      return p
    }

    /* Singleton Zero-Leak Live2D Stage Controller:
     * Maintains AT MOST ONE PIXI.Application / WebGL context across studio, sidebar, and floating overlay forms.
     * Reparents the single canvas element cleanly when forms switch, captures naturalW/naturalH once (zero compound scale),
     * and destroys WebGL + ResizeObserver + pointer listeners cleanly on dispose. */
    function createSingletonLive2dController() {
      let app = null
      let model = null
      let naturalW = 1
      let naturalH = 1
      let activeHostEl = null
      let resizeObserver = null
      let bootingPromise = null
      let disposed = false
      let currentModelFile = null
      let mouthOpenY = 0
      let speaking = false
      let lastMouthDriven = false

      const fitToHost = () => {
        if (!app || !model || !activeHostEl) return
        const w = Math.max(96, activeHostEl.clientWidth || 260)
        const h = Math.max(110, activeHostEl.clientHeight || 300)
        try {
          app.renderer.resize(w, h)
          const baseScale = Math.min((w * 1.15) / naturalW, (h * 1.35) / naturalH)
          model.scale.set(baseScale)
          model.anchor.set(0.5, 0.5)
          model.x = w * 0.5
          model.y = h * 0.64
        } catch {
          /* ignore transient resize during unmount */
        }
      }

      const attachResizeObserver = (el) => {
        if (resizeObserver) {
          try { resizeObserver.disconnect() } catch {}
          resizeObserver = null
        }
        if (el && typeof ResizeObserver === 'function') {
          resizeObserver = new ResizeObserver(() => fitToHost())
          resizeObserver.observe(el)
        }
      }

      let lastAppliedActionId = null
      let pendingAction = null
      let appliedActionCount = 0
      let lastExpression = 'neutral'
      let lastMotion = 'neutral'
      let explicitHandleLockUntil = 0
      let explicitExpHoldUntil = 0
      let lastSpeechEndedAt = 0
      let interactionMood = 'idle'
      let organicStartMs = Date.now()
      let nextBlinkAt = Date.now() + 2600
      let blinkStartAt = 0
      let nextIdleMotionAt = Date.now() + 10000
      let idleMotionsList = ['random1', 'random2', 'random3', 'neutral']

      const setCoreParamSmooth = (core, id, value, weight = 1) => {
        try {
          if (typeof core.setParameterValueById === 'function') {
            core.setParameterValueById(id, value, weight)
          }
        } catch {}
      }

      const runActionOnLiveModel = (expression, motion, actionId, opts = {}) => {
        if (!model) return false
        try {
          const nowMs = Date.now()
          const isExplicitHandle = !opts.organic && actionId !== 'boot-initial'
          if (typeof expression === 'string' && expression && typeof model.expression === 'function') {
            let resolvedExp = expression
            try {
              const exprMgr =
                model.internalModel &&
                model.internalModel.motionManager &&
                model.internalModel.motionManager.expressionManager
              const defs = exprMgr && Array.isArray(exprMgr.definitions) ? exprMgr.definitions : null
              if (defs) {
                const lower = expression.toLowerCase()
                const matchedDef = defs.find((d) => String(d?.Name || d?.name || '').toLowerCase() === lower)
                if (matchedDef && (matchedDef.Name || matchedDef.name)) {
                  resolvedExp = String(matchedDef.Name || matchedDef.name)
                }
              }
            } catch {}
            /* Item E: Zero hard expression reset before switching — let Live2D Cubism 4 native smooth interpolation crossfade cleanly. */
            void model.expression(resolvedExp)
            lastExpression = resolvedExp
            if (isExplicitHandle) {
              explicitHandleLockUntil = Math.max(explicitHandleLockUntil, nowMs + 3500)
              explicitExpHoldUntil = Math.max(explicitExpHoldUntil, nowMs + 5000)
            }
          }
          if (typeof motion === 'string' && motion && typeof model.motion === 'function') {
            const mp =
              typeof window !== 'undefined' &&
              window.PIXI &&
              window.PIXI.live2d &&
              window.PIXI.live2d.MotionPriority
                ? window.PIXI.live2d.MotionPriority
                : null
            const priorityVal = opts.organic
              ? (mp && mp.IDLE) || 1
              : opts.interrupt
                ? (mp && mp.FORCE) || 3
                : (mp && mp.NORMAL) || 2
            void model.motion(motion, undefined, priorityVal)
            lastMotion = motion
            if (isExplicitHandle) {
              explicitHandleLockUntil = Math.max(explicitHandleLockUntil, nowMs + 3200)
            }
          }
          if (actionId) lastAppliedActionId = actionId
          appliedActionCount += 1
          return true
        } catch {
          return false
        }
      }

      const applyAction = (expression, motion, actionId, opts) => {
        if (actionId && actionId === lastAppliedActionId) return
        if (!model) {
          pendingAction = { expression, motion, actionId: actionId || null, opts }
          return
        }
        runActionOnLiveModel(expression, motion, actionId, opts)
      }

      const mountInto = async (hostEl, modelFile) => {
        if (disposed || !hostEl) return
        activeHostEl = hostEl
        if (modelFile && !currentModelFile) {
          currentModelFile = modelFile
        }
        if (app && app.view) {
          if (app.view.parentNode !== hostEl) {
            hostEl.innerHTML = ''
            hostEl.appendChild(app.view)
          }
          attachResizeObserver(hostEl)
          fitToHost()
          return
        }
        const targetModel = modelFile || currentModelFile
        if (!targetModel || bootingPromise) return
        currentModelFile = targetModel
        bootingPromise = (async () => {
          try {
            await loadVendorScriptOnce('/amadeus-studio/api/avatar-assets/vendor/pixi.min.js')
            await loadVendorScriptOnce('/amadeus-studio/api/avatar-assets/vendor/live2dcubismcore.min.js')
            await loadVendorScriptOnce('/amadeus-studio/api/avatar-assets/vendor/cubism4.min.js')
            if (disposed || !window.PIXI || !window.PIXI.live2d || !window.PIXI.live2d.Live2DModel) return

            const width = Math.max(96, (activeHostEl && activeHostEl.clientWidth) || 260)
            const height = Math.max(110, (activeHostEl && activeHostEl.clientHeight) || 300)
            app = new window.PIXI.Application({
              width,
              height,
              backgroundAlpha: 0,
              antialias: true,
              autoDensity: true,
              resolution: (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
            })
            app.view.style.width = '100%'
            app.view.style.height = '100%'
            app.view.style.display = 'block'

            const modelUrl = `/amadeus-studio/api/avatar-assets/model/${encodeURIComponent(currentModelFile)}`
            model = await window.PIXI.live2d.Live2DModel.from(modelUrl, { autoInteract: false })
            if (disposed) {
              try { app.destroy(true) } catch {}
              app = null
              model = null
              return
            }
            naturalW = Math.max(1, (model.internalModel && model.internalModel.width) || model.width || 1000)
            naturalH = Math.max(1, (model.internalModel && model.internalModel.height) || model.height || 1000)
            app.stage.addChild(model)

            const internal = model.internalModel
            if (internal && internal.coreModel && typeof internal.update === 'function') {
              const origUpdate = internal.update.bind(internal)
              internal.update = (dt, now) => {
                origUpdate(dt, now)
                const core = internal.coreModel
                const nowMs = Date.now()
                const t = (nowMs - organicStartMs) / 1000

                /* Item E: Explicit handles remain highest authority; hold explicit expression 4~6s post-speech,
                 * then smoothly blend back to natural soft state when no new explicit handle arrives. */
                if (speaking) {
                  explicitExpHoldUntil = Math.max(explicitExpHoldUntil, nowMs + 5000)
                  setCoreParamSmooth(core, 'ParamMouthOpenY', Math.min(1, Math.max(0, mouthOpenY)), 1)
                  lastMouthDriven = true
                } else if (lastMouthDriven) {
                  setCoreParamSmooth(core, 'ParamMouthOpenY', 0, 1)
                  lastMouthDriven = false
                  lastSpeechEndedAt = nowMs
                  explicitExpHoldUntil = Math.max(explicitExpHoldUntil, nowMs + 5000)
                }

                if (
                  !speaking &&
                  explicitExpHoldUntil > 0 &&
                  nowMs > explicitExpHoldUntil &&
                  lastExpression !== 'smile1' &&
                  lastExpression !== 'neutral'
                ) {
                  explicitExpHoldUntil = 0
                  runActionOnLiveModel('smile1', null, null, { organic: true })
                }

                /* Low-priority organic idle layer: gentle breathing, random natural blink, state-aware gaze/head micro-drift. */
                const explicitLocked = nowMs < explicitHandleLockUntil
                const breathVal = 0.5 + 0.5 * Math.sin(t * 1.45)
                setCoreParamSmooth(core, 'ParamBreath', breathVal, 0.75)

                if (!explicitLocked) {
                  /* Randomized natural blink (every 2.8s ~ 6.2s, ~160ms smooth curve) */
                  if (blinkStartAt === 0 && nowMs >= nextBlinkAt) {
                    blinkStartAt = nowMs
                  }
                  if (blinkStartAt > 0) {
                    const elapsedBlink = nowMs - blinkStartAt
                    if (elapsedBlink >= 165) {
                      blinkStartAt = 0
                      nextBlinkAt = nowMs + 2800 + Math.floor(Math.random() * 3400)
                      setCoreParamSmooth(core, 'ParamEyeLOpen', 1, 0.9)
                      setCoreParamSmooth(core, 'ParamEyeROpen', 1, 0.9)
                    } else {
                      const phase = elapsedBlink / 165
                      const eyeOpen = Math.abs(Math.cos(phase * Math.PI))
                      setCoreParamSmooth(core, 'ParamEyeLOpen', Math.max(0.04, eyeOpen), 0.9)
                      setCoreParamSmooth(core, 'ParamEyeROpen', Math.max(0.04, eyeOpen), 0.9)
                    }
                  }

                  /* Gentle state-modulated head & gaze micro-drift (idle / listen / think / speak) */
                  const mood = speaking ? 'speak' : interactionMood || 'idle'
                  const ampX = mood === 'speak' ? 4.2 : mood === 'listen' ? 2.6 : mood === 'think' ? 3.5 : 2.2
                  const ampY = mood === 'think' ? 3.0 : mood === 'listen' ? 2.0 : 1.8
                  const biasY = mood === 'think' ? 2.8 : mood === 'listen' ? 1.2 : 0
                  const biasEyeY = mood === 'think' ? 0.25 : 0
                  setCoreParamSmooth(core, 'ParamAngleX', Math.sin(t * 0.42) * ampX, 0.35)
                  setCoreParamSmooth(core, 'ParamAngleY', biasY + Math.sin(t * 0.31 + 0.7) * ampY, 0.35)
                  setCoreParamSmooth(core, 'ParamAngleZ', Math.sin(t * 0.27 + 1.4) * 1.8, 0.3)
                  setCoreParamSmooth(core, 'ParamEyeBallX', Math.sin(t * 0.35 + 0.3) * 0.22, 0.35)
                  setCoreParamSmooth(core, 'ParamEyeBallY', biasEyeY + Math.cos(t * 0.29) * 0.14, 0.35)

                  /* Low-priority MotionPriority.IDLE natural ambient motion loop (never interrupts explicit handles) */
                  if (!speaking && nowMs >= nextIdleMotionAt && nowMs - lastSpeechEndedAt > 4000) {
                    nextIdleMotionAt = nowMs + 9500 + Math.floor(Math.random() * 5000)
                    const pickMot = idleMotionsList[Math.floor(Math.random() * idleMotionsList.length)] || 'neutral'
                    const idlePriority =
                      (typeof window !== 'undefined' &&
                        window.PIXI &&
                        window.PIXI.live2d &&
                        window.PIXI.live2d.MotionPriority &&
                        window.PIXI.live2d.MotionPriority.IDLE) ||
                      1
                    try {
                      void model.motion(pickMot, undefined, idlePriority)
                    } catch {}
                  }
                }
              }
            }

            if (activeHostEl) {
              activeHostEl.innerHTML = ''
              activeHostEl.appendChild(app.view)
              attachResizeObserver(activeHostEl)
              fitToHost()
            }
            if (pendingAction) {
              const queued = pendingAction
              pendingAction = null
              runActionOnLiveModel(queued.expression, queued.motion, queued.actionId)
            } else {
              runActionOnLiveModel('smile1', 'neutral', 'boot-initial')
            }
          } catch {
            /* Graceful no-WebGL fallback */
          } finally {
            bootingPromise = null
          }
        })()
      }

      const api = {
        mountInto,
        setMouth(isSpeakingNow, level) {
          const nextSpeaking = Boolean(isSpeakingNow)
          if (speaking && !nextSpeaking) {
            lastSpeechEndedAt = Date.now()
            explicitExpHoldUntil = Math.max(explicitExpHoldUntil, lastSpeechEndedAt + 5000)
          }
          speaking = nextSpeaking
          mouthOpenY = speaking ? Math.max(0, Math.min(1, Number(level) || 0)) : 0
        },
        setInteractionState(mood) {
          if (mood === 'idle' || mood === 'listen' || mood === 'think' || mood === 'speak') {
            interactionMood = mood
          }
        },
        applyAction,
        getMetrics() {
          return {
            disposed,
            booted: Boolean(model),
            hasHost: Boolean(activeHostEl),
            appliedActionCount,
            lastExpression,
            lastMotion,
            lastActionId: lastAppliedActionId,
          }
        },
        dispose() {
          disposed = true
          activeHostEl = null
          pendingAction = null
          if (resizeObserver) {
            try { resizeObserver.disconnect() } catch {}
            resizeObserver = null
          }
          if (app) {
            try { app.destroy(true) } catch {}
            app = null
          }
          model = null
          if (typeof window !== 'undefined' && window.__AMADEUS_LIVE2D_CTRL__ === api) {
            delete window.__AMADEUS_LIVE2D_CTRL__
          }
        },
      }
      if (typeof window !== 'undefined') {
        window.__AMADEUS_LIVE2D_CTRL__ = api
      }
      return api
    }

    const DEFAULT_CLIENT_SETTINGS = {
      llmMode: 'dsh-auto',
      dshProvider: '',
      dshModel: '',
      directModel: 'deepseek-flash',
      visionModel: 'deepseek-flash',
      ttsProvider: 'fish-audio',
      ttsVoice: '4c0b21b2ddb247d8ba45a1c1e84afe64',
      ttsVoiceZh: '',
      ttsVoiceJa: '',
      ttsVoiceEn: '',
      ttsSpeed: 1.0,
      ttsEnabled: true,
      subtitleLanguage: 'auto',
      speechLanguage: 'follow-subtitle',
      asrProvider: 'fun-asr-nano',
      mosslandModel: 'moss-transcribe-diarize-flash-2026-09-02',
      semanticBargeInEnabled: true,
      vadThreshold: 0.012,
      proactiveRestraint: 'balanced',
      proactiveCooldownMs: 45000,
      doNotDisturb: false,
      screenObserveEnabled: false,
      videoCallEnabled: false,
      cameraFps: 0.5,
      screenFps: 0.25,
      visionQualityMode: 'auto',
      visionMotionThreshold: 0.06,
      visionWatchPatrolIntervalMs: 1500,
      visionIdlePatrolIntervalMs: 12000,
      contextMaxImages: 10,
      contextImagesUnlimited: false,
      privacyProjectionMode: 'strict-projection',
      sessionReusePolicy: 'dialectical',
      defaultWorkspaceId: '',
      allowedWorkspaceIds: [],
      amadeusPermissionPreset: '',
      subagentAllowedModels: [],
      subagentAllowedModelsCustom: false,
      personaName: 'Amadeus（牧濑红莉栖）',
      personaStyle: '',
      okabeMode: false,
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ensureNativeStyles()

        const getService = (name) => {
          try {
            if (typeof ctx.get === 'function') return ctx.get(name)
            return ctx[name] || null
          } catch {
            return null
          }
        }

        const openDshSession = (sessionId) =>
          resolvePlanBPrimeOpenSession(sessionId, getService('uiWorkspace'), getService('sessions'), getService('layout'))

        const openDshTimelineForSession = (sessionId) => {
          const sid = sessionId || store.getState().activeSessionId
          if (!sid) return
          try {
            const sr = getService('sidebarRight')
            if (sr && typeof sr.openTabIn === 'function') {
              sr.openTabIn(sid, 'timeline')
            }
          } catch {}
          openDshSession(sid)
        }

        const openAmadeusFullView = () => {
          try {
            const layout = getService('layout')
            if (layout && typeof layout.selectPanel === 'function') {
              layout.selectPanel(PANEL_ID)
            }
          } catch {}
        }

        const openNativeSettings = () => {
          try {
            const settingsSvc = getService('settings')
            if (settingsSvc && typeof settingsSvc.open === 'function') {
              settingsSvc.open('amadeus')
              return
            }
          } catch {}
          try {
            const layout = getService('layout')
            if (layout && typeof layout.openSettings === 'function') {
              layout.openSettings('amadeus')
              return
            }
            if (layout && typeof layout.selectPanel === 'function') {
              layout.selectPanel('settings')
            }
          } catch {}
        }

        const readNativePermissionLabel = () => {
          const st = store.getState()
          const cur =
            (st.permissionsCatalog && st.permissionsCatalog.amadeusPreset) ||
            (st.serverState && st.serverState.permissions && st.serverState.permissions.amadeusPreset) ||
            ''
          const map = {
            'read-only': '只读',
            'workspace-write': '工作区写入',
            auto: '自动',
            'danger-full-access': '完全访问',
            custom: '自定义',
          }
          if (typeof cur === 'string' && cur) return map[cur] || cur
          return '默认权限'
        }

        const readNativeTimelineTrees = (sessionId) => {
          const trees = []
          if (sessionId) {
            try {
              const sessions = getService('sessions')
              const binding = sessions && typeof sessions.binding === 'function' ? sessions.binding(sessionId) : null
              const projections = binding && binding.session && binding.session.projections
              const face = projections && typeof projections.faceOf === 'function' ? projections.faceOf('timeline') : null
              const snap = face && typeof face.getSnapshot === 'function' ? face.getSnapshot() : face
              if (snap && Array.isArray(snap.trees)) {
                trees.push(...snap.trees)
              }
            } catch {}
          }
          if (trees.length > 0) return trees
          const st = store.getState()
          if (sessionId && st.timelineBySession && st.timelineBySession[sessionId] && Array.isArray(st.timelineBySession[sessionId].trees)) {
            return st.timelineBySession[sessionId].trees
          }
          if (st.timelineData && Array.isArray(st.timelineData.trees) && st.timelineData.trees.length > 0) {
            return st.timelineData.trees
          }
          if (st.serverState && st.serverState.timeline && Array.isArray(st.serverState.timeline.trees)) {
            return st.serverState.timeline.trees
          }
          return []
        }

        const live2dCtrl = createSingletonLive2dController()

        /* Shared Reactive Store (single SSE connection + real REST/WS bindings across all 3 forms). */
        const storeListeners = new Set()
        let appState = {
          serverState: null,
          workspaces: [],
          sessions: [],
          selectedWorkspaceId: '',
          activeSessionId: null,
          history: [],
          userTrack: { committed: '', partial: '' },
          assistantTrack: { text: '', cutMark: '', ghost: '' },
          voiceState: 'idle', /* idle | listen | speak | overlap | yield */
          voiceCallActive: false,
          videoCallActive: false,
          screenObserving: false,
          petOverlayOpen: false,
          petModeLabel: '',
          dnd: false,
          ttsEnabled: true,
          rmsUser: 0,
          rmsAi: 0,
          topologyRuntime: null,
          displayViewModel: null,
          displayActiveView: 'topology',
          workspaceSpotlight: null,
          mirrorSessionId: null,
          mirrorFollowSpotlight: true,
          permissionsCatalog: null,
          pendingApprovals: [],
          pendingUserQuestions: [],
          timelineData: null,
          timelineBySession: {},
          inspectedSessionId: null,
          dismissedCardIds: [],
          readTaskIds: {},
          popoverRibbonId: null,
          activeUtteranceId: null,
          generation: 1,
          visionTargetMenuOpen: false,
          visionWindowsList: [],
          activeVisionWindowNodeId: null,
          activeVisionWindowTitle: '',
          activeVisionRegion: null,
        }

        const store = {
          getState: () => appState,
          setState(patch) {
            appState = typeof patch === 'function' ? patch(appState) : { ...appState, ...patch }
            try {
              const mood =
                appState.voiceState === 'speak'
                  ? 'speak'
                  : appState.voiceState === 'listen'
                    ? 'listen'
                    : hostAudio && hostAudio.isThinking
                      ? 'think'
                      : 'idle'
              live2dCtrl.setInteractionState?.(mood)
            } catch {}
            for (const fn of storeListeners) {
              try { fn(appState) } catch {}
            }
          },
          subscribe(fn) {
            storeListeners.add(fn)
            return () => storeListeners.delete(fn)
          },
        }

        /* Main-Frame Full-Duplex Streaming Audio Engine (WebSocket 16kHz PCM + Chunked TTS + Dual-Mode Playback Queue). */
        const MAIN_CLIENT_ID = `main-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
        const hostAudio = {
          clientId: MAIN_CLIENT_ID,
          audioOwnerClientId: MAIN_CLIENT_ID,
          generation: 1,
          stopEpoch: 0,
          workerRunId: 0,
          micToken: 0,
          voiceEnabled: false,
          isSpeaking: false,
          isThinking: false,
          activeChatAbortControllers: new Set(),
          audioCtx: null,
          ttsGain: null,
          ttsAnalyser: null,
          activeSourceNode: null,
          activeAudioEl: null,
          ttsQueue: [],
          ttsWorkerRunning: false,
          lipTimer: null,
          activeUtteranceId: null,
          completedSentences: [],
          completedSubtitleSentences: [],
          activeSentenceText: '',
          activeSubtitleText: '',
          activeSentenceIndex: -1,
          activeSentenceStartedAt: 0,
          activeSentenceDurationMs: 0,
          micStream: null,
          micSource: null,
          micProcessor: null,
          wsAudio: null,
          pcmChunks: [],
          pcmSamples: 0,
          preRollChunks: [],
          preRollSamples: 0,
          vadThreshold: 0.012,
          asrConfig: { provider: 'dsh-builtin-stt', language: 'zh' },
          lastDispatchedSpeech: '',
          lastDispatchedSpeechAt: 0,
          speakingStartedAt: 0,
          thinkingStartedAt: 0,
          audioWatchdogTimer: null,
          audioDiag: {
            micActive: false,
            trackReadyState: 'none',
            audioCtxState: 'none',
            sampleRate: 0,
            rmsCurrent: 0,
            rmsPeak: 0,
            vadThreshold: 0.012,
            vadTriggeredCount: 0,
            echoGateDroppedCount: 0,
            asrFramesSent: 0,
            lastAsrText: '',
            chatTurnsTriggered: 0,
            isSpeaking: false,
            isThinking: false,
            watchdogHeals: 0,
            wsState: 'closed',
            lastError: null,
          },
        }

        const ensureMainAudioCtx = () => {
          if (!hostAudio.audioCtx && typeof window !== 'undefined') {
            const Ctor = window.AudioContext || window.webkitAudioContext
            if (Ctor) {
              hostAudio.audioCtx = new Ctor()
              hostAudio.ttsGain = hostAudio.audioCtx.createGain()
              hostAudio.ttsAnalyser = hostAudio.audioCtx.createAnalyser()
              hostAudio.ttsAnalyser.fftSize = 256
              hostAudio.ttsGain.connect(hostAudio.audioCtx.destination)
              hostAudio.ttsAnalyser.connect(hostAudio.ttsGain)
            }
          }
          return hostAudio.audioCtx
        }

        const reportPlaybackProgress = (override = {}) => {
          if (!hostAudio.activeUtteranceId) return
          /* R5-6: Report ONLY subtitle track so dual-track Japanese speechText NEVER overwrites Chinese subtitles. */
          const subDone =
            hostAudio.completedSubtitleSentences.length > 0
              ? hostAudio.completedSubtitleSentences
              : hostAudio.completedSentences
          void fetch('/amadeus-studio/api/playback/progress', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              utteranceId: hostAudio.activeUtteranceId,
              generation: hostAudio.generation,
              completedSentences: subDone,
              activeSentenceIndex: hostAudio.activeSentenceIndex,
              activeSentenceRatio: typeof override.activeSentenceRatio === 'number' ? override.activeSentenceRatio : 0,
            }),
          }).catch(() => {})
        }

        const reportTtsPipelineStage = (entry) => {
          try {
            void fetch('/amadeus-studio/api/tts/diagnostics', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ clientId: MAIN_CLIENT_ID, role: 'main', ...(entry || {}) }),
            }).catch(() => {})
          } catch {}
        }

        const claimMainAudioOwner = (force = false) => {
          try {
            void fetch('/amadeus-studio/api/audio/claim', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ clientId: MAIN_CLIENT_ID, role: 'main', force: Boolean(force) }),
            })
              .then((r) => (r.ok ? r.json() : null))
              .then((j) => {
                if (j && j.audioOwnerClientId) hostAudio.audioOwnerClientId = j.audioOwnerClientId
              })
              .catch(() => {})
          } catch {}
        }

        const stopMainTts = (nextGen, opts = {}) => {
          hostAudio.stopEpoch += 1
          hostAudio.workerRunId += 1
          if (hostAudio.activeUtteranceId) {
            let ratio = 0
            if (hostAudio.activeSentenceDurationMs > 0 && hostAudio.activeSentenceStartedAt > 0) {
              ratio = Math.max(
                0,
                Math.min(1, (Date.now() - hostAudio.activeSentenceStartedAt) / hostAudio.activeSentenceDurationMs),
              )
            }
            reportPlaybackProgress({ activeSentenceRatio: ratio })
          }
          /* Spec 016: Only advance generation from server-authoritative signals; local stops use stopEpoch
             so client-side barge-in/mute NEVER drifts ahead of server generation and silences future turns! */
          if (opts && opts.fromServer && typeof nextGen === 'number' && nextGen > hostAudio.generation) {
            hostAudio.generation = nextGen
          }
          for (const queued of hostAudio.ttsQueue) {
            if (queued && queued.prefetchCtrl) {
              try { queued.prefetchCtrl.abort('barge-in') } catch {}
            }
          }
          hostAudio.ttsQueue.length = 0
          hostAudio.ttsWorkerRunning = false
          hostAudio.isSpeaking = false
          if (hostAudio.lipTimer) {
            clearInterval(hostAudio.lipTimer)
            hostAudio.lipTimer = null
          }
          hostAudio.activeUtteranceId = null
          hostAudio.completedSentences = []
          hostAudio.completedSubtitleSentences = []
          hostAudio.activeSentenceText = ''
          hostAudio.activeSubtitleText = ''
          hostAudio.activeSentenceIndex = -1
          hostAudio.activeSentenceStartedAt = 0
          hostAudio.activeSentenceDurationMs = 0
          if (hostAudio.activeSourceNode) {
            try { hostAudio.activeSourceNode.stop() } catch {}
            hostAudio.activeSourceNode = null
          }
          if (hostAudio.activeAudioEl) {
            try {
              hostAudio.activeAudioEl.pause()
              hostAudio.activeAudioEl.src = ''
            } catch {}
            hostAudio.activeAudioEl = null
          }
          if (typeof window !== 'undefined' && window.speechSynthesis) {
            try { window.speechSynthesis.cancel() } catch {}
          }
          live2dCtrl.setMouth(false, 0)
          try {
            void fetch('/amadeus-studio/api/voice/state', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ clientId: MAIN_CLIENT_ID, speaking: false, mouthLevel: 0 }),
            }).catch(() => {})
          } catch {}
          store.setState({
            rmsAi: 0,
            voiceState: hostAudio.voiceEnabled ? 'listen' : 'idle',
          })
        }

        /* Parallel TTS prefetch pipeline with retry + zero silent swallows + full tts-pipeline telemetry (Spec 016). */
        const prefetchTtsItem = (item) => {
          const ctrl = typeof AbortController === 'function' ? new AbortController() : null
          item.prefetchCtrl = ctrl
          const buildPayload = (overrideSource) =>
            JSON.stringify({
              text: item.text,
              subtitleText: item.subtitleText || item.text,
              speechItemId: item.speechItemId || undefined,
              triggerSource: overrideSource || item.triggerSource || 'clause',
              allowReplay: Boolean(item.allowReplay),
              utteranceId: item.utteranceId || undefined,
              index: typeof item.index === 'number' ? item.index : 0,
              generation: item.generation,
              ...(item.speechLanguage ? { speechLanguage: item.speechLanguage } : {}),
              ttsConfig: item.ttsConfig || {},
            })
          const fetchOnce = (url, overrideSource) =>
            fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: buildPayload(overrideSource),
              ...(ctrl ? { signal: ctrl.signal } : {}),
            }).then(async (res) => {
              if (res.status === 204 || (res.headers && res.headers.get('X-Amadeus-Dedup-Blocked') === '1')) {
                console.info(
                  `[Amadeus][speaker] DUPLICATE_SUPPRESSED speechItemId=${item.speechItemId || `${item.utteranceId || ''}:${item.index ?? 0}`} source=${item.triggerSource || 'clause'} reason=server-204-dedup-blocked`,
                )
                reportTtsPipelineStage({
                  stage: 'drop',
                  utteranceId: item.utteranceId,
                  index: item.index,
                  generation: item.generation,
                  dropReason: 'DUPLICATE_SUPPRESSED:server-204',
                })
                return { ok: false, stale: true, dedupBlocked: true, buf: null }
              }
              if (res.status === 409) {
                reportTtsPipelineStage({
                  stage: 'drop',
                  utteranceId: item.utteranceId,
                  index: item.index,
                  generation: item.generation,
                  dropReason: 'http-409-stale-generation',
                })
                return { ok: false, stale: true, buf: null }
              }
              if (!res.ok) {
                return { ok: false, stale: false, status: res.status, buf: null }
              }
              const buf = await res.arrayBuffer()
              return { ok: Boolean(buf && buf.byteLength > 0), stale: false, status: res.status, buf }
            })
          item.audioPromise = fetchOnce('/amadeus-studio/api/tts/stream')
            .catch((err) => ({ ok: false, stale: false, err: String(err || 'fetch-error'), buf: null }))
            .then(async (first) => {
              if (first && first.ok && first.buf) return first.buf
              if ((first && (first.stale || first.dedupBlocked)) || item.stopEpoch !== hostAudio.stopEpoch) return null
              /* Single automatic fallback retry via /api/tts when transient stream error occurs (NEVER on 204 dedup!). */
              try {
                const retry = await fetchOnce('/amadeus-studio/api/tts', 'fallback')
                if (retry && retry.ok && retry.buf) {
                  reportTtsPipelineStage({
                    stage: 'fallbackRecovered',
                    utteranceId: item.utteranceId,
                    index: item.index,
                    generation: item.generation,
                    detail: 'recovered-via-api-tts-retry',
                  })
                  return retry.buf
                }
              } catch {}
              reportTtsPipelineStage({
                stage: 'drop',
                utteranceId: item.utteranceId,
                index: item.index,
                generation: item.generation,
                dropReason: `prefetch-failed:${first?.status || first?.err || 'empty-audio'}`,
              })
              return null
            })
          return item
        }

        const playViaHtmlAudioFallback = (arrayBuf, item) =>
          new Promise((resolve) => {
            try {
              const blob = new Blob([arrayBuf], { type: 'audio/mpeg' })
              const url = URL.createObjectURL(blob)
              const el = new Audio(url)
              hostAudio.activeAudioEl = el
              hostAudio.isSpeaking = true
              hostAudio.speakingStartedAt = Date.now()
              store.setState({ voiceState: 'speak', rmsAi: 0.25 })
              let settled = false
              const done = (ok) => {
                if (settled) return
                settled = true
                clearTimeout(guard)
                if (hostAudio.activeAudioEl === el) hostAudio.activeAudioEl = null
                try { URL.revokeObjectURL(url) } catch {}
                if (ok && item.stopEpoch === hostAudio.stopEpoch) {
                  hostAudio.completedSentences.push(String(item.text || ''))
                  if (item.subtitleText) hostAudio.completedSubtitleSentences.push(String(item.subtitleText))
                  reportPlaybackProgress({ activeSentenceRatio: 1 })
                  reportTtsPipelineStage({ stage: 'playEnd', utteranceId: item.utteranceId, index: item.index, generation: item.generation, detail: 'html-audio-fallback' })
                }
                resolve()
              }
              const guard = setTimeout(() => { try { el.pause() } catch {} done(false) }, 20000)
              el.onended = () => done(true)
              el.onerror = () => {
                reportTtsPipelineStage({ stage: 'drop', utteranceId: item.utteranceId, index: item.index, generation: item.generation, dropReason: 'html-audio-onerror' })
                done(false)
              }
              void el.play().catch((err) => {
                reportTtsPipelineStage({ stage: 'drop', utteranceId: item.utteranceId, index: item.index, generation: item.generation, dropReason: `html-audio-play-rejected:${err?.message || err}` })
                done(false)
              })
            } catch (err) {
              reportTtsPipelineStage({ stage: 'drop', utteranceId: item.utteranceId, index: item.index, generation: item.generation, dropReason: `html-audio-exception:${err?.message || err}` })
              resolve()
            }
          })

        const playOneMainTts = async (item) => {
          if (item.stopEpoch !== hostAudio.stopEpoch) return
          const arrayBuf = item.audioPromise ? await item.audioPromise : null
          if (!arrayBuf || item.stopEpoch !== hostAudio.stopEpoch) return

          const ctxAudio = ensureMainAudioCtx()
          if (!ctxAudio) {
            await playViaHtmlAudioFallback(arrayBuf, item)
            return
          }
          if (ctxAudio.state === 'suspended') {
            try { await Promise.race([ctxAudio.resume(), new Promise((r) => setTimeout(r, 800))]) } catch {}
          }
          if (ctxAudio.state === 'suspended') {
            reportTtsPipelineStage({ stage: 'fallbackRecovered', utteranceId: item.utteranceId, index: item.index, generation: item.generation, detail: 'audiocontext-suspended-using-html-audio' })
            await playViaHtmlAudioFallback(arrayBuf, item)
            return
          }
          let playbackStarted = false
          try {
            const decoded = await ctxAudio.decodeAudioData(arrayBuf.slice(0))
            if (item.stopEpoch !== hostAudio.stopEpoch) return
            reportTtsPipelineStage({
              stage: 'playStart',
              utteranceId: item.utteranceId,
              index: item.index,
              generation: item.generation,
              ms: Math.round((decoded.duration || 0) * 1000),
            })
            await new Promise((resolve) => {
              const source = ctxAudio.createBufferSource()
              source.buffer = decoded
              source.connect(hostAudio.ttsAnalyser)
              hostAudio.activeSourceNode = source
              hostAudio.isSpeaking = true
              hostAudio.speakingStartedAt = Date.now()
              hostAudio.activeSentenceText = String(item.text || '')
              hostAudio.activeSubtitleText = String(item.subtitleText || item.text || '')
              hostAudio.activeSentenceIndex =
                typeof item.index === 'number' ? item.index : hostAudio.completedSentences.length
              hostAudio.activeSentenceStartedAt = Date.now()
              hostAudio.activeSentenceDurationMs = Math.max(100, Math.round((decoded.duration || 1) * 1000))
              /* R5-3: Register active TTS echo reference on the studio bridge so ASR mechanically drops self-echo. */
              void fetch('/amadeus-studio/api/audio/echo-ref', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  speechText: hostAudio.activeSentenceText,
                  subtitleText: hostAudio.activeSubtitleText,
                  durationMs: hostAudio.activeSentenceDurationMs,
                }),
              }).catch(() => {})
              store.setState({ voiceState: 'speak', rmsAi: 0.25 })
              let settled = false
              const finishPlayback = (completedNormally) => {
                if (settled) return
                settled = true
                clearTimeout(safetyTimer)
                if (hostAudio.activeSourceNode === source) hostAudio.activeSourceNode = null
                if (completedNormally && item.stopEpoch === hostAudio.stopEpoch && item.text) {
                  hostAudio.completedSentences.push(String(item.text))
                  if (item.subtitleText) {
                    hostAudio.completedSubtitleSentences.push(String(item.subtitleText))
                  }
                  reportPlaybackProgress({ activeSentenceRatio: 1 })
                  reportTtsPipelineStage({
                    stage: 'playEnd',
                    utteranceId: item.utteranceId,
                    index: item.index,
                    generation: item.generation,
                  })
                }
                resolve()
              }
              const safetyTimer = setTimeout(() => {
                try { source.stop() } catch {}
                hostAudio.audioDiag.watchdogHeals += 1
                reportTtsPipelineStage({
                  stage: 'drop',
                  utteranceId: item.utteranceId,
                  index: item.index,
                  generation: item.generation,
                  dropReason: 'playback-safety-timeout',
                })
                finishPlayback(false)
              }, Math.max(5500, hostAudio.activeSentenceDurationMs + 5500))
              source.onended = () => finishPlayback(true)
              playbackStarted = true
              source.start(0)
            })
          } catch (err) {
            if (playbackStarted) {
              console.info(
                `[Amadeus][speaker] DUPLICATE_SUPPRESSED speechItemId=${item.speechItemId || ''} source=fallback reason=webaudio-already-started`,
              )
              return
            }
            reportTtsPipelineStage({
              stage: 'fallbackRecovered',
              utteranceId: item.utteranceId,
              index: item.index,
              generation: item.generation,
              detail: `decode-error-fallback:${err instanceof Error ? err.message : String(err)}`,
            })
            await playViaHtmlAudioFallback(arrayBuf, item)
          }
        }

        const drainMainTtsQueue = async () => {
          if (hostAudio.ttsWorkerRunning) return
          hostAudio.ttsWorkerRunning = true
          const myRunId = ++hostAudio.workerRunId
          const ttsBins = new Uint8Array(128)
          let lastVoiceStateRelayAt = 0
          const relayVoiceStateToDeskPet = (speaking, mouthLevel = 0, force = false) => {
            const nowTs = Date.now()
            if (!force && nowTs - lastVoiceStateRelayAt < 40) return
            lastVoiceStateRelayAt = nowTs
            try {
              void fetch('/amadeus-studio/api/voice/state', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  clientId: MAIN_CLIENT_ID,
                  speaking: Boolean(speaking),
                  mouthLevel: Number(Math.max(0, Math.min(1, mouthLevel)).toFixed(3)),
                }),
              }).catch(() => {})
            } catch {}
          }
          if (!hostAudio.lipTimer) {
            hostAudio.lipTimer = setInterval(() => {
              if (!hostAudio.isSpeaking) return
              let rms = 0.14
              if (hostAudio.activeSourceNode && hostAudio.ttsAnalyser) {
                hostAudio.ttsAnalyser.getByteTimeDomainData(ttsBins)
                let sum = 0
                for (let i = 0; i < ttsBins.length; i += 1) {
                  const v = (ttsBins[i] - 128) / 128
                  sum += v * v
                }
                rms = Math.sqrt(sum / ttsBins.length)
              }
              const mouthVal = Math.min(1, rms * 3.8)
              live2dCtrl.setMouth(true, mouthVal)
              relayVoiceStateToDeskPet(true, mouthVal, false)
              store.setState({ rmsAi: rms })
            }, 45)
          }
          try {
            while (hostAudio.ttsQueue.length > 0 && myRunId === hostAudio.workerRunId) {
              const next = hostAudio.ttsQueue.shift()
              if (!next || next.stopEpoch !== hostAudio.stopEpoch) continue
              await playOneMainTts(next)
            }
          } finally {
            if (myRunId === hostAudio.workerRunId) {
              hostAudio.ttsWorkerRunning = false
              hostAudio.isSpeaking = false
              hostAudio.speakingStartedAt = 0
              if (hostAudio.lipTimer) {
                clearInterval(hostAudio.lipTimer)
                hostAudio.lipTimer = null
              }
              live2dCtrl.setMouth(false, 0)
              relayVoiceStateToDeskPet(false, 0, true)
              store.setState({
                rmsAi: 0,
                voiceState: hostAudio.voiceEnabled ? 'listen' : 'idle',
              })
              if (typeof flushPendingQueuedTurns === 'function') {
                void flushPendingQueuedTurns()
              }
            }
          }
        }

        /* Spec 021 A3: Browser-window singleton idempotent speechItemId gate eliminates double-play even across multiple effects/tabs. */
        const playedSpeechItemIds =
          typeof window !== 'undefined'
            ? (window.__AMADEUS_PLAYED_SPEECH_IDS__ = window.__AMADEUS_PLAYED_SPEECH_IDS__ || new Map())
            : new Map()
        const mainPlayedTextHashes =
          typeof window !== 'undefined'
            ? (window.__AMADEUS_PLAYED_TEXT_HASHES__ = window.__AMADEUS_PLAYED_TEXT_HASHES__ || new Map())
            : new Map()
        const normalizeMainDedupText = (raw) =>
          String(raw || '')
            .toLowerCase()
            .replace(/[\s，,。！？!?；;、:："“”'‘’()（）\[\]【】~…—\-]+/g, '')
            .trim()

        const enqueueTtsItem = (data) => {
          if (data && data.speakAloud === false) return
          const triggerSource = String((data && data.triggerSource) || 'clause')
          const speechBody = String(data.speechText || data.text || '').trim()
          if (!speechBody) {
            reportTtsPipelineStage({
              stage: 'drop',
              utteranceId: data.utteranceId || null,
              index: typeof data.index === 'number' ? data.index : null,
              dropReason: 'empty-speech-body',
            })
            return
          }
          /* Strict window-singleton idempotent dedup lock: canonical speechItemId = (utteranceId:clauseIndex) + 12s normalized text hash */
          const nowDedup = Date.now()
          for (const [k, entry] of playedSpeechItemIds.entries()) {
            const ts = typeof entry === 'number' ? entry : entry.ts
            if (nowDedup - ts > 60000) playedSpeechItemIds.delete(k)
          }
          for (const [k, ts] of mainPlayedTextHashes.entries()) {
            if (nowDedup - ts > 12000) mainPlayedTextHashes.delete(k)
          }
          const resolvedUttId = typeof data.utteranceId === 'string' && data.utteranceId ? data.utteranceId : ''
          const resolvedIdx = typeof data.index === 'number' ? data.index : 0
          const speechItemId =
            typeof data.speechItemId === 'string' && data.speechItemId
              ? data.speechItemId
              : resolvedUttId
                ? `${resolvedUttId}:${resolvedIdx}`
                : ''
          if (speechItemId) {
            const prev = playedSpeechItemIds.get(speechItemId)
            if (prev) {
              const firstSource = typeof prev === 'object' ? prev.firstSource : 'unknown'
              console.info(
                `[Amadeus][speaker] DUPLICATE_SUPPRESSED speechItemId=${speechItemId} source=${triggerSource} firstSource=${firstSource} reason=client-speechItemId-dedup`,
              )
              reportTtsPipelineStage({
                stage: 'drop',
                utteranceId: resolvedUttId || null,
                index: resolvedIdx,
                dropReason: `DUPLICATE_SUPPRESSED:${triggerSource}`,
              })
              return
            }
            playedSpeechItemIds.set(speechItemId, { ts: nowDedup, firstSource: triggerSource })
          }
          const normKey = normalizeMainDedupText(speechBody)
          if (!data.allowReplay && normKey.length >= 2) {
            const prevTs = mainPlayedTextHashes.get(normKey)
            if (typeof prevTs === 'number' && nowDedup - prevTs <= 12000) {
              console.info(
                `[Amadeus][speaker] DUPLICATE_SUPPRESSED speechItemId=${speechItemId || normKey.slice(0, 24)} source=${triggerSource} reason=client-short-window-text-dedup`,
              )
              reportTtsPipelineStage({
                stage: 'drop',
                utteranceId: resolvedUttId || null,
                index: resolvedIdx,
                dropReason: `DUPLICATE_SUPPRESSED:text-window:${triggerSource}`,
              })
              return
            }
            mainPlayedTextHashes.set(normKey, nowDedup)
          }
          const reqGen = typeof data.generation === 'number' ? data.generation : hostAudio.generation
          ensureMainAudioCtx()
          const playbackMode = data.playbackMode === 'preemptive' ? 'preemptive' : 'fifo-overlap'
          if (playbackMode === 'preemptive') {
            stopMainTts(reqGen, { fromServer: true })
          } else if (reqGen > hostAudio.generation) {
            hostAudio.generation = reqGen
          }
          if (typeof data.utteranceId === 'string' && data.utteranceId && data.utteranceId !== hostAudio.activeUtteranceId) {
            hostAudio.activeUtteranceId = data.utteranceId
            hostAudio.completedSentences = []
            hostAudio.completedSubtitleSentences = []
            hostAudio.activeSubtitleText = ''
            hostAudio.activeSentenceIndex = -1
          }
          const subtitleBody =
            typeof data.subtitleText === 'string' && data.subtitleText.trim()
              ? data.subtitleText
              : typeof data.text === 'string' && data.text.trim()
                ? data.text
                : speechBody
          reportTtsPipelineStage({
            stage: 'enqueue',
            utteranceId: typeof data.utteranceId === 'string' ? data.utteranceId : hostAudio.activeUtteranceId,
            index: typeof data.index === 'number' ? data.index : hostAudio.ttsQueue.length,
            generation: reqGen,
            detail: `${triggerSource}:${speechBody.slice(0, 48)}`,
          })
          const queuedItem = prefetchTtsItem({
            speechItemId,
            triggerSource,
            allowReplay: Boolean(data.allowReplay),
            utteranceId: typeof data.utteranceId === 'string' ? data.utteranceId : hostAudio.activeUtteranceId,
            index: typeof data.index === 'number' ? data.index : hostAudio.ttsQueue.length,
            text: speechBody,
            subtitleText: subtitleBody,
            speechLanguage: typeof data.speechLanguage === 'string' ? data.speechLanguage : undefined,
            generation: reqGen,
            stopEpoch: hostAudio.stopEpoch,
            playbackMode,
            ttsConfig: data.ttsConfig || {},
          })
          hostAudio.ttsQueue.push(queuedItem)
          hostAudio.ttsQueue.sort((a, b) => a.stopEpoch - b.stopEpoch || a.generation - b.generation || a.index - b.index)
          void drainMainTtsQueue()
        }

        const encodeFloatToPcm16Base64 = (floatSamples) => {
          const buf = new ArrayBuffer(floatSamples.length * 2)
          const view = new DataView(buf)
          for (let i = 0; i < floatSamples.length; i += 1) {
            const c = Math.max(-1, Math.min(1, floatSamples[i]))
            view.setInt16(i * 2, c < 0 ? c * 0x8000 : c * 0x7fff, true)
          }
          const bytes = new Uint8Array(buf)
          let bin = ''
          for (let i = 0; i < bytes.length; i += 0x4000) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x4000))
          }
          return btoa(bin)
        }

        const reportAudioDiagnosticsNow = () => {
          try {
            const firstTrack =
              hostAudio.micStream && typeof hostAudio.micStream.getAudioTracks === 'function'
                ? hostAudio.micStream.getAudioTracks()[0] || null
                : null
            hostAudio.audioDiag.micActive = Boolean(hostAudio.voiceEnabled)
            hostAudio.audioDiag.trackReadyState = firstTrack ? String(firstTrack.readyState || 'unknown') : 'none'
            hostAudio.audioDiag.audioCtxState = hostAudio.audioCtx ? String(hostAudio.audioCtx.state || 'unknown') : 'none'
            hostAudio.audioDiag.sampleRate = hostAudio.audioCtx ? Number(hostAudio.audioCtx.sampleRate || 0) : 0
            hostAudio.audioDiag.vadThreshold = Number(hostAudio.vadThreshold || 0.012)
            hostAudio.audioDiag.isSpeaking = Boolean(hostAudio.isSpeaking)
            hostAudio.audioDiag.isThinking = Boolean(hostAudio.isThinking)
            hostAudio.audioDiag.wsState = hostAudio.wsAudio
              ? ['connecting', 'open', 'closing', 'closed'][hostAudio.wsAudio.readyState] || 'unknown'
              : 'closed'
            void fetch('/amadeus-studio/api/audio/diagnostics', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...hostAudio.audioDiag, clientId: MAIN_CLIENT_ID }),
            }).catch(() => {})
          } catch {}
        }

        const stopContinuousMic = () => {
          hostAudio.micToken += 1
          hostAudio.voiceEnabled = false
          if (hostAudio.audioWatchdogTimer) {
            clearInterval(hostAudio.audioWatchdogTimer)
            hostAudio.audioWatchdogTimer = null
          }
          if (hostAudio.wsAudio) {
            try { hostAudio.wsAudio.close() } catch {}
            hostAudio.wsAudio = null
          }
          if (hostAudio.micProcessor) {
            try { hostAudio.micProcessor.disconnect() } catch {}
            hostAudio.micProcessor = null
          }
          if (hostAudio.micZeroGain) {
            try { hostAudio.micZeroGain.disconnect() } catch {}
            hostAudio.micZeroGain = null
          }
          if (hostAudio.micSource) {
            try { hostAudio.micSource.disconnect() } catch {}
            hostAudio.micSource = null
          }
          if (hostAudio.micStream) {
            try {
              for (const tr of hostAudio.micStream.getTracks()) tr.stop()
            } catch {}
            hostAudio.micStream = null
          }
          hostAudio.pcmChunks = []
          hostAudio.pcmSamples = 0
          hostAudio.preRollChunks = []
          hostAudio.preRollSamples = 0
          reportAudioDiagnosticsNow()
          store.setState({
            voiceCallActive: false,
            rmsUser: 0,
            voiceState: hostAudio.isSpeaking ? 'speak' : 'idle',
          })
        }

        const downsampleTo16kBoxLinear = (input, inputSampleRate) => {
          const ratio = Math.max(1, (inputSampleRate || 48000) / 16000)
          const outLen = Math.max(1, Math.floor(input.length / ratio))
          const out = new Float32Array(outLen)
          for (let i = 0; i < outLen; i += 1) {
            const start = i * ratio
            const end = Math.min(input.length, (i + 1) * ratio)
            const sIdx = Math.floor(start)
            const eIdx = Math.min(input.length, Math.ceil(end))
            let acc = 0
            let cnt = 0
            for (let j = sIdx; j < eIdx; j += 1) {
              acc += input[j]
              cnt += 1
            }
            out[i] = cnt > 0 ? acc / cnt : input[Math.min(input.length - 1, sIdx)]
          }
          return out
        }

        const startContinuousMic = async () => {
          if (hostAudio.voiceEnabled) return
          const myMicToken = ++hostAudio.micToken
          if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            hostAudio.audioDiag.lastError = 'mediaDevices.getUserMedia unavailable'
            reportAudioDiagnosticsNow()
            return
          }
          try {
            /* #7: Unlock AudioContext synchronously within the user click gesture BEFORE awaiting getUserMedia. */
            const ctxAudio = ensureMainAudioCtx()
            if (!ctxAudio) {
              hostAudio.audioDiag.lastError = 'AudioContext unavailable'
              reportAudioDiagnosticsNow()
              return
            }
            if (ctxAudio.state === 'suspended') {
              try { void ctxAudio.resume() } catch {}
            }
            const stream = await navigator.mediaDevices.getUserMedia({
              audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            })
            /* 015-3: R-4 race-free drain — if stopped while getUserMedia was pending, immediately release tracks. */
            if (myMicToken !== hostAudio.micToken) {
              try {
                for (const tr of stream.getTracks()) tr.stop()
              } catch {}
              return
            }
            if (ctxAudio.state === 'suspended') {
              try { await ctxAudio.resume() } catch {}
            }
            if (myMicToken !== hostAudio.micToken) {
              try {
                for (const tr of stream.getTracks()) tr.stop()
              } catch {}
              return
            }
            hostAudio.micStream = stream
            hostAudio.voiceEnabled = true
            hostAudio.lastDispatchedSpeech = ''
            hostAudio.lastDispatchedSpeechAt = 0
            hostAudio.audioDiag.lastError = null
            hostAudio.preRollChunks = []
            hostAudio.preRollSamples = 0
            let lastSpeechAt = 0
            let hasPendingSpeech = false
            /* R5-5: Auto-enable unified TTS output when entering full-duplex voice call. */
            if (store.getState().ttsEnabled === false) {
              store.setState({ ttsEnabled: true })
              void fetch('/amadeus-studio/api/settings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ttsEnabled: true }),
              }).catch(() => {})
            }
            store.setState({ voiceCallActive: true, voiceState: hostAudio.isSpeaking ? 'speak' : 'listen' })

            /* #7: Deadlock watchdog self-heals stuck isSpeaking / isThinking / suspended AudioContext and reports telemetry. */
            if (hostAudio.audioWatchdogTimer) clearInterval(hostAudio.audioWatchdogTimer)
            hostAudio.audioWatchdogTimer = setInterval(() => {
              if (!hostAudio.voiceEnabled || myMicToken !== hostAudio.micToken) return
              const nowMs = Date.now()
              if (hostAudio.audioCtx && hostAudio.audioCtx.state === 'suspended') {
                try { void hostAudio.audioCtx.resume() } catch {}
                hostAudio.audioDiag.watchdogHeals += 1
              }
              const speakElapsed = hostAudio.speakingStartedAt > 0 ? nowMs - hostAudio.speakingStartedAt : 0
              const speakBudget = Math.max(12000, (hostAudio.activeSentenceDurationMs || 0) + 5000)
              if (hostAudio.isSpeaking && !hostAudio.activeSourceNode && speakElapsed > 2500) {
                hostAudio.isSpeaking = false
                hostAudio.speakingStartedAt = 0
                hostAudio.audioDiag.watchdogHeals += 1
                store.setState({ voiceState: 'listen', rmsAi: 0 })
              } else if (hostAudio.isSpeaking && speakElapsed > speakBudget) {
                stopMainTts(hostAudio.generation + 1)
                hostAudio.audioDiag.watchdogHeals += 1
              }
              if (hostAudio.isThinking && hostAudio.thinkingStartedAt > 0 && nowMs - hostAudio.thinkingStartedAt > 45000) {
                hostAudio.isThinking = false
                hostAudio.thinkingStartedAt = 0
                hostAudio.audioDiag.watchdogHeals += 1
              }
              reportAudioDiagnosticsNow()
            }, 1500)

            const resetAsrCursor = () => {
              if (hostAudio.wsAudio && hostAudio.wsAudio.readyState === 1) {
                hostAudio.wsAudio.send(JSON.stringify({ type: 'reset', sessionId: 'live-mic-stream' }))
              } else {
                void fetch('/amadeus-studio/api/asr/stream/reset', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ sessionId: 'live-mic-stream' }),
                }).catch(() => {})
              }
            }

            const triggerCommittedVoiceTurn = (committedText) => {
              const clean = String(committedText || '').trim()
              if (!clean || clean.length < 2) return
              const nowMs = Date.now()
              /* #7: Expire duplicate speech guard after 3500ms so repeating a phrase works cleanly. */
              if (
                clean === hostAudio.lastDispatchedSpeech &&
                hostAudio.lastDispatchedSpeechAt > 0 &&
                nowMs - hostAudio.lastDispatchedSpeechAt < 3500
              ) {
                return
              }
              /* Milestone 1.1: NEVER silently swallow voice turns while isThinking! Self-heal stale lock & route ALL live voice to TurnArbitrator. */
              if (hostAudio.isThinking && hostAudio.thinkingStartedAt > 0 && nowMs - hostAudio.thinkingStartedAt > 45000) {
                hostAudio.isThinking = false
                hostAudio.thinkingStartedAt = 0
                hostAudio.audioDiag.watchdogHeals += 1
              }
              hostAudio.lastDispatchedSpeech = clean
              hostAudio.lastDispatchedSpeechAt = nowMs
              hostAudio.audioDiag.lastAsrText = clean
              hostAudio.audioDiag.chatTurnsTriggered += 1
              hasPendingSpeech = false
              resetAsrCursor()
              if (hostAudio.isSpeaking || hostAudio.isThinking) {
                void arbitrateAndDispatchTurn(clean, 'voice')
                return
              }
              void sendChatTurn(clean, { arbitrationMode: 'append-stream' })
            }

            const handleStreamAsrPayload = (m) => {
              if (!m || typeof m !== 'object') return
              /* R5-3: Mechanically drop TTS self-echo frames before touching userTrack or arbitration. */
              if (m.echoFiltered === true) {
                hostAudio.audioDiag.echoGateDroppedCount += 1
                return
              }
              const arb = m.type === 'turn_arbitration' ? m : m.arbitration || null
              const isSimOverlapNow = store.getState().serverState?.duplexStreamMode === 'simultaneous-overlap'
              if (arb) {
                if (arb.shouldInterrupt && !isSimOverlapNow) {
                  const subPlayed = hostAudio.completedSubtitleSentences.join('')
                  stopMainTts(hostAudio.generation + 1)
                  store.setState((s) => {
                    /* R5-6: Never overwrite subtitleText (e.g. zh) with speechText (e.g. ja). */
                    const curSub = s.assistantTrack.text || ''
                    const safePrefix =
                      arb.playedPrefix && curSub && curSub.startsWith(arb.playedPrefix)
                        ? arb.playedPrefix
                        : subPlayed && curSub && curSub.startsWith(subPlayed)
                          ? subPlayed
                          : curSub
                    return {
                      ...s,
                      voiceState: 'yield',
                      assistantTrack: {
                        text: safePrefix,
                        cutMark: arb.cutMark || '已说到此处 · 已被你打断',
                        ghost: curSub.length > safePrefix.length ? curSub.slice(safePrefix.length) : '',
                      },
                    }
                  })
                  if (arb.action === 'interrupt-steer' && m.committed) {
                    triggerCommittedVoiceTurn(m.committed)
                  }
                } else if (arb.action === 'continue-overlap') {
                  store.setState({ voiceState: 'overlap' })
                }
              }
              if (m.type === 'asr_update' || typeof m.partial === 'string' || typeof m.interimText === 'string' || typeof m.committed === 'string') {
                const liveInterim = typeof m.interimText === 'string' ? m.interimText : typeof m.partial === 'string' ? m.partial : ''
                store.setState((s) => ({
                  ...s,
                  userTrack: {
                    committed: typeof m.committed === 'string' ? m.committed : s.userTrack.committed,
                    partial: liveInterim,
                  },
                }))
                if (m.type === 'asr_flushed' && m.committed) {
                  triggerCommittedVoiceTurn(m.committed)
                } else if (m.deltaCommitted && /[。！？!?]$/.test(String(m.committed || '').trim()) && !hostAudio.isSpeaking) {
                  triggerCommittedVoiceTurn(m.committed)
                }
              }
            }

            /* Under Electron dsh-app:// custom protocol, forwardWebRequest strips Upgrade headers;
               connect WS directly to local studio loopback 127.0.0.1:18420 with HTTP chunk fallback. */
            const isDshCustomProto = typeof window !== 'undefined' && window.location.protocol === 'dsh-app:'
            const wsProto = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:'
            const wsHost = isDshCustomProto
              ? '127.0.0.1:18420'
              : typeof window !== 'undefined' && window.location.host
                ? window.location.host
                : '127.0.0.1:18420'
            const wsUrl = `${wsProto}//${wsHost}/amadeus-studio/ws/audio-stream`
            if (typeof WebSocket === 'function') {
              try {
                const ws = new WebSocket(wsUrl)
                ws.onmessage = (ev) => {
                  try {
                    handleStreamAsrPayload(JSON.parse(String(ev.data)))
                  } catch {}
                }
                ws.onerror = () => {
                  if (hostAudio.wsAudio === ws) hostAudio.wsAudio = null
                }
                ws.onclose = () => {
                  if (hostAudio.wsAudio === ws) hostAudio.wsAudio = null
                }
                hostAudio.wsAudio = ws
              } catch {
                hostAudio.wsAudio = null
              }
            }

            const src = ctxAudio.createMediaStreamSource(stream)
            const proc = ctxAudio.createScriptProcessor(4096, 1, 1)
            const zeroGain = ctxAudio.createGain()
            zeroGain.gain.value = 0
            const sampleRate = ctxAudio.sampleRate || 48000
            let lastPushAt = Date.now()
            let httpInFlight = false
            const PRE_ROLL_MAX_SAMPLES = 8800 /* ~550ms at 16kHz so Fun-ASR-Nano / SenseVoice never clips initial syllables */
            const SILENCE_HANGOVER_MS = 480

            const sendBufferedPcmNow = (rmsValue) => {
              if (hostAudio.pcmSamples <= 0) return Promise.resolve(false)
              const merged = new Float32Array(hostAudio.pcmSamples)
              let off = 0
              for (const c of hostAudio.pcmChunks) {
                merged.set(c, off)
                off += c.length
              }
              hostAudio.pcmChunks = []
              hostAudio.pcmSamples = 0
              const pcmBase64 = encodeFloatToPcm16Base64(merged)
              const payload = {
                type: 'audio_chunk',
                sessionId: 'live-mic-stream',
                generation: hostAudio.generation,
                sampleRate: 16000,
                rms: rmsValue,
                isSpeaking: hostAudio.isSpeaking,
                isThinking: hostAudio.isThinking,
                utteranceId: hostAudio.activeUtteranceId,
                pcmBase64,
              }
              hostAudio.audioDiag.asrFramesSent += 1
              if (hostAudio.wsAudio && hostAudio.wsAudio.readyState === 1) {
                hostAudio.wsAudio.send(JSON.stringify(payload))
                return Promise.resolve(true)
              }
              if (httpInFlight) return Promise.resolve(false)
              httpInFlight = true
              return fetch('/amadeus-studio/api/asr/stream/chunk', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((data) => {
                  if (data) handleStreamAsrPayload(data)
                  return true
                })
                .catch(() => false)
                .finally(() => {
                  httpInFlight = false
                })
            }

            const flushSilenceEndpoint = (rmsValue = 0) => {
              if (!hasPendingSpeech) return
              hasPendingSpeech = false
              /* #7: Always flush any trailing buffered PCM chunks BEFORE dispatching ASR flush so short utterances are never dropped! */
              const sendFlushSignal = () => {
                if (hostAudio.wsAudio && hostAudio.wsAudio.readyState === 1) {
                  hostAudio.wsAudio.send(JSON.stringify({ type: 'flush', sessionId: 'live-mic-stream' }))
                } else {
                  void fetch('/amadeus-studio/api/asr/stream/flush', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sessionId: 'live-mic-stream' }),
                  })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((data) => {
                      if (data && data.echoFiltered !== true && data.committed) {
                        triggerCommittedVoiceTurn(data.committed)
                      }
                    })
                    .catch(() => {})
                }
              }
              if (hostAudio.pcmSamples >= 1600) {
                void sendBufferedPcmNow(rmsValue).then(() => sendFlushSignal())
              } else {
                sendFlushSignal()
              }
            }

            proc.onaudioprocess = (ev) => {
              if (!hostAudio.voiceEnabled || myMicToken !== hostAudio.micToken) return
              const input = ev.inputBuffer.getChannelData(0)
              let sum = 0
              for (let i = 0; i < input.length; i += 1) sum += input[i] * input[i]
              const rms = Math.sqrt(sum / input.length)
              hostAudio.audioDiag.rmsCurrent = Number(rms.toFixed(4))
              if (rms > hostAudio.audioDiag.rmsPeak) {
                hostAudio.audioDiag.rmsPeak = Number(rms.toFixed(4))
              }
              store.setState({ rmsUser: rms })

              const down = downsampleTo16kBoxLinear(input, sampleRate)
              const now = Date.now()
              /* Raise double-talk gate while TTS is playing to suppress residual speaker bleed. */
              const activeVadGate = hostAudio.isSpeaking ? hostAudio.vadThreshold * 1.85 : hostAudio.vadThreshold

              if (rms >= activeVadGate) {
                if (!hasPendingSpeech) {
                  hostAudio.audioDiag.vadTriggeredCount += 1
                  if (hostAudio.preRollChunks.length > 0) {
                    for (const pre of hostAudio.preRollChunks) {
                      hostAudio.pcmChunks.push(pre)
                      hostAudio.pcmSamples += pre.length
                    }
                    hostAudio.preRollChunks = []
                    hostAudio.preRollSamples = 0
                  }
                }
                lastSpeechAt = now
                hasPendingSpeech = true
              } else if (hasPendingSpeech && lastSpeechAt > 0 && now - lastSpeechAt >= SILENCE_HANGOVER_MS) {
                flushSilenceEndpoint(rms)
              }

              if (hasPendingSpeech) {
                hostAudio.pcmChunks.push(down)
                hostAudio.pcmSamples += down.length
              } else {
                hostAudio.preRollChunks.push(down)
                hostAudio.preRollSamples += down.length
                while (hostAudio.preRollSamples > PRE_ROLL_MAX_SAMPLES && hostAudio.preRollChunks.length > 1) {
                  const dropped = hostAudio.preRollChunks.shift()
                  if (dropped) hostAudio.preRollSamples -= dropped.length
                }
              }

              if (now - lastPushAt >= 320 && hostAudio.pcmSamples >= 3200 && (hasPendingSpeech || rms >= activeVadGate * 0.6)) {
                lastPushAt = now
                void sendBufferedPcmNow(rms)
              }
            }
            src.connect(proc)
            proc.connect(zeroGain)
            zeroGain.connect(ctxAudio.destination)
            hostAudio.micSource = src
            hostAudio.micProcessor = proc
            hostAudio.micZeroGain = zeroGain
            reportAudioDiagnosticsNow()
          } catch (err) {
            hostAudio.audioDiag.lastError = err instanceof Error ? err.message : String(err || 'mic start failed')
            stopContinuousMic()
          }
        }

        const pendingQueuedTurns = []
        const pendingMergedTexts = []
        let mergeFlushTimer = null
        let lastUserSubmitAt = 0

        const flushPendingQueuedTurns = async () => {
          if (hostAudio.isSpeaking || hostAudio.isThinking) return
          if (pendingMergedTexts.length > 0) {
            const combined = pendingMergedTexts.splice(0).join('\n')
            if (combined.trim()) {
              await sendChatTurn(combined, { arbitrationMode: 'merge-pending' })
              return
            }
          }
          if (pendingQueuedTurns.length > 0) {
            const next = pendingQueuedTurns.shift()
            if (next && next.text) {
              await sendChatTurn(next.text, { arbitrationMode: next.arbitrationMode || 'queue-after-current' })
            }
          }
        }

        const arbitrateAndDispatchTurn = async (rawText, inputChannel = 'text', opts = {}) => {
          const clean = String(rawText || '').trim()
          if (!clean) return
          let acceptedNotified = false
          const notifyAccepted = () => {
            if (acceptedNotified) return
            acceptedNotified = true
            if (typeof opts?.onAccepted === 'function') {
              try { opts.onAccepted() } catch {}
            }
          }
          const nowMs = Date.now()
          /* M2-G0: Self-heal stale isThinking / isSpeaking locks even when continuous mic watchdog is off. */
          if (hostAudio.isThinking && hostAudio.thinkingStartedAt > 0 && nowMs - hostAudio.thinkingStartedAt > 35000) {
            hostAudio.isThinking = false
            hostAudio.thinkingStartedAt = 0
          }
          if (
            hostAudio.isSpeaking &&
            !hostAudio.activeSourceNode &&
            !hostAudio.activeAudioEl &&
            hostAudio.ttsQueue.length === 0 &&
            hostAudio.speakingStartedAt > 0 &&
            nowMs - hostAudio.speakingStartedAt > 20000
          ) {
            hostAudio.isSpeaking = false
            hostAudio.speakingStartedAt = 0
          }
          const msSinceLastInput = lastUserSubmitAt > 0 ? nowMs - lastUserSubmitAt : Infinity
          lastUserSubmitAt = nowMs

          if (!hostAudio.isSpeaking && !hostAudio.isThinking && pendingMergedTexts.length === 0) {
            return await sendChatTurn(clean, { arbitrationMode: 'append-stream', onAccepted: notifyAccepted })
          }

          const playedSubtitleNow =
            hostAudio.completedSubtitleSentences.join('') ||
            store.getState().assistantTrack.text ||
            ''
          const arbCtrl = new AbortController()
          const arbTm = setTimeout(() => arbCtrl.abort('client-arbitrate-timeout'), 1500)
          try {
            const r = await fetch('/amadeus-studio/api/turn/arbitrate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: arbCtrl.signal,
              body: JSON.stringify({
                text: clean,
                inputChannel,
                rms: hostAudio.audioDiag.rmsCurrent,
                isSpeaking: Boolean(hostAudio.isSpeaking),
                isGenerating: Boolean(hostAudio.isThinking),
                playedText: playedSubtitleNow,
                generatingText: store.getState().assistantTrack.text || '',
                pendingQueueCount: hostAudio.ttsQueue.length,
                pendingTexts: [...pendingMergedTexts, ...pendingQueuedTurns.map((q) => q.text)].slice(0, 4),
                msSinceLastInput: Number.isFinite(msSinceLastInput) ? msSinceLastInput : null,
              }),
            })
            clearTimeout(arbTm)
            const arb = r.ok ? await r.json().catch(() => null) : null
            const isSimOverlapNow = store.getState().serverState?.duplexStreamMode === 'simultaneous-overlap'
            const fallbackDecision = isSimOverlapNow ? 'append-stream' : 'interrupt-and-pivot'
            const decision = arb && arb.ok ? arb.decision : fallbackDecision
            /* M2-G2 Layer 3 Anti-Noise & Milestone 1.1 Backchannel: NEVER interrupt playback and NEVER enter chat history. */
            if (decision === 'ignore-noise' || decision === 'backchannel-continue' || arb?.recordToHistory === false) {
              return
            }
            if (decision === 'interrupt-and-pivot' || decision === 'barge-in-interrupt') {
              for (const c of [...hostAudio.activeChatAbortControllers]) {
                try { c.abort('arbitrated-interrupt-and-pivot') } catch {}
              }
              hostAudio.activeChatAbortControllers.clear()
              hostAudio.isThinking = false
              hostAudio.thinkingStartedAt = 0
              pendingQueuedTurns.length = 0
              pendingMergedTexts.length = 0
              if (mergeFlushTimer) { clearTimeout(mergeFlushTimer); mergeFlushTimer = null }
              const nextGen = typeof arb?.generation === 'number' ? Math.max(hostAudio.generation + 1, arb.generation) : hostAudio.generation + 1
              stopMainTts(nextGen)
              hostAudio.generation = nextGen
              store.setState((s) => ({ ...s, generation: nextGen, voiceState: s.voiceCallActive ? 'listen' : 'idle' }))
              if (arb?.feedToPipeline !== false) {
                return await sendChatTurn(clean, { arbitrationMode: 'interrupt-and-pivot', onAccepted: notifyAccepted })
              }
              notifyAccepted()
              return { ok: true }
            }
            if (decision === 'steer-active') {
              /* M1.2: Stop stale foreground TTS so outdated reply doesn't keep speaking over the steered update. */
              if (hostAudio.isSpeaking) stopMainTts(hostAudio.generation)
              return await sendChatTurn(clean, { arbitrationMode: 'steer-active', steer: true, onAccepted: notifyAccepted })
            }
            if (decision === 'merge-pending') {
              pendingMergedTexts.push(clean)
              notifyAccepted()
              store.setState((s) => ({
                ...s,
                userTrack: { committed: pendingMergedTexts.join(' / '), partial: '（已合并待发）' },
              }))
              if (mergeFlushTimer) clearTimeout(mergeFlushTimer)
              mergeFlushTimer = setTimeout(() => {
                mergeFlushTimer = null
                if (!hostAudio.isThinking && !hostAudio.isSpeaking) {
                  void flushPendingQueuedTurns()
                }
              }, 900)
              return { ok: true }
            }
            if (decision === 'queue-after-current' || decision === 'yield-after-clause') {
              pendingQueuedTurns.push({ text: clean, arbitrationMode: 'queue-after-current' })
              notifyAccepted()
              store.setState((s) => ({
                ...s,
                userTrack: { committed: s.userTrack.committed || clean, partial: `（已顺位排队 ${pendingQueuedTurns.length} 条）` },
              }))
              return { ok: true }
            }
            /* append-stream: keep in-flight TTS uninterrupted while concurrently streaming next response into the TTS queue! */
            return await sendChatTurn(clean, { arbitrationMode: 'append-stream', onAccepted: notifyAccepted })
          } catch {
            const isSimOverlapNow = store.getState().serverState?.duplexStreamMode === 'simultaneous-overlap'
            if (isSimOverlapNow) {
              return await sendChatTurn(clean, { arbitrationMode: 'append-stream', onAccepted: notifyAccepted })
            } else {
              const nextGen = hostAudio.generation + 1
              stopMainTts(nextGen)
              hostAudio.generation = nextGen
              return await sendChatTurn(clean, { arbitrationMode: 'interrupt-and-pivot', onAccepted: notifyAccepted })
            }
          } finally {
            clearTimeout(arbTm)
          }
        }

        const sendChatTurn = async (rawText, opts = {}) => {
          const text = String(rawText || '').trim()
          if (!text) return
          const arbitrationMode = typeof opts.arbitrationMode === 'string' ? opts.arbitrationMode : ''
          const preserveCurrentDisplay = arbitrationMode === 'append-stream' && hostAudio.isSpeaking
          /* Spec 016: Synchronously unlock AudioContext on user gesture & renew main audio ownership. */
          const ctxAudio = ensureMainAudioCtx()
          if (ctxAudio && ctxAudio.state === 'suspended') {
            try { void ctxAudio.resume() } catch {}
          }
          claimMainAudioOwner(false)
          const st = store.getState()
          hostAudio.isThinking = true
          hostAudio.thinkingStartedAt = Date.now()
          store.setState((s) => ({
            ...s,
            userTrack: { committed: text, partial: '' },
            assistantTrack: preserveCurrentDisplay ? s.assistantTrack : { text: '', cutMark: '', ghost: '' },
            voiceState: s.voiceCallActive ? 'listen' : 'idle',
          }))

          const reqCtrl = typeof AbortController === 'function' ? new AbortController() : null
          if (reqCtrl) hostAudio.activeChatAbortControllers.add(reqCtrl)
          const reqTimeout = reqCtrl
            ? setTimeout(() => {
                try { reqCtrl.abort('chat-stream-timeout') } catch {}
              }, 90000)
            : null
          try {
            const res = await fetch('/amadeus-studio/api/chat/stream', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              ...(reqCtrl ? { signal: reqCtrl.signal } : {}),
              body: JSON.stringify({
                text,
                clientId: MAIN_CLIENT_ID,
                clientRole: 'main',
                arbitrationMode: arbitrationMode || undefined,
                ...(opts.steer === true ? { steer: true } : {}),
                selectedWorkspaceId: st.selectedWorkspaceId || undefined,
              }),
            })
            if (!res.ok || !res.body) {
              const errBody = await res.text().catch(() => '')
              store.setState((s) => ({
                ...s,
                assistantTrack: {
                  text: `对话请求失败（HTTP ${res.status}${errBody ? '：' + errBody.slice(0, 120) : ''}）`,
                  cutMark: '',
                  ghost: '',
                },
              }))
              void refreshHistory()
              return { ok: false, status: res.status }
            }
            if (typeof opts.onAccepted === 'function') {
              try { opts.onAccepted() } catch {}
            }
            const reader = res.body.getReader()
            const decoder = new TextDecoder()
            let buf = ''
            let acc = ''
            let lastDeltaSeq = 0
            let doneSeen = false
            while (true) {
              const { value, done } = await reader.read()
              if (done) break
              buf += decoder.decode(value, { stream: true })
              const blocks = buf.split(/\r?\n\r?\n/)
              buf = blocks.pop() || ''
              for (const blk of blocks) {
                let evName = 'message'
                let dataStr = ''
                for (const line of blk.split(/\r?\n/)) {
                  if (line.startsWith('event:')) evName = line.slice(6).trim()
                  else if (line.startsWith('data:')) dataStr += line.slice(5).trim()
                }
                if (!dataStr) continue
                let d
                try { d = JSON.parse(dataStr) } catch { continue }
                if (evName === 'meta' && typeof d.generation === 'number') {
                  hostAudio.generation = Math.max(hostAudio.generation, d.generation)
                  store.setState({ generation: hostAudio.generation, activeUtteranceId: d.utteranceId || null })
                } else if (evName === 'step_commit' && typeof d.text === 'string' && d.text.trim()) {
                  /* Milestone 1.3: Commit finished speaking step as its OWN independent bubble, then start fresh acc for next step! */
                  const committedText = d.text.trim()
                  const committedId = d.segmentId || `seg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
                  acc = ''
                  store.setState((s) => {
                    const prevHist = Array.isArray(s.history) ? s.history : []
                    const exists = prevHist.some((h) => h && (h.entryId === committedId || h.segmentId === committedId))
                    const nextHist = exists
                      ? prevHist
                      : [...prevHist, { entryId: committedId, segmentId: committedId, role: 'assistant', content: committedText, recordedAt: Date.now() }]
                    return {
                      ...s,
                      history: nextHist,
                      assistantTrack: { text: '', cutMark: '', ghost: '' },
                    }
                  })
                  void refreshHistory()
                } else if (evName === 'delta' && typeof d.delta === 'string') {
                  if (doneSeen) continue
                  if (typeof d.seq === 'number') {
                    if (d.seq <= lastDeltaSeq) continue
                    lastDeltaSeq = d.seq
                  }
                  acc += d.delta
                  store.setState((s) => ({ ...s, assistantTrack: { text: acc, cutMark: '', ghost: '' } }))
                } else if (evName === 'sentence' && (typeof d.speechText === 'string' || typeof d.text === 'string')) {
                  const canSpeak = d.speakAloud !== false && (!d.audioOwnerClientId || d.audioOwnerClientId === MAIN_CLIENT_ID)
                  if (store.getState().ttsEnabled !== false && canSpeak) {
                    enqueueTtsItem({
                      speechItemId: d.speechItemId || undefined,
                      triggerSource: 'clause',
                      utteranceId: d.utteranceId,
                      index: d.index,
                      text: d.speechText || d.text,
                      subtitleText: d.subtitleText || d.text || '',
                      speechLanguage: typeof d.speechLanguage === 'string' ? d.speechLanguage : undefined,
                      speakAloud: d.speakAloud,
                      generation: d.generation,
                      playbackMode: 'fifo-overlap',
                    })
                  }
                } else if (evName === 'avatar_action') {
                  live2dCtrl.applyAction(d.expression, d.motion, d.actionId)
                } else if (evName === 'session_action') {
                  void refreshAllState()
                } else if (evName === 'error') {
                  const errMsg = typeof d.message === 'string' && d.message.trim() ? d.message.trim() : '服务端编排异常'
                  store.setState((s) => ({
                    ...s,
                    assistantTrack: { text: `对话编排报错：${errMsg}`, cutMark: '', ghost: '' },
                  }))
                  void refreshHistory()
                } else if (evName === 'aborted') {
                  const partial = typeof d.partialText === 'string' && d.partialText.trim() ? d.partialText.trim() : acc
                  store.setState((s) => ({
                    ...s,
                    assistantTrack: partial
                      ? { text: partial, cutMark: '本轮已中止', ghost: '' }
                      : { text: s.assistantTrack.text || '本轮回复已中断，可继续输入。', cutMark: '', ghost: '' },
                  }))
                  void refreshHistory()
                } else if (evName === 'done') {
                  if (doneSeen) continue
                  doneSeen = true
                  store.setState((s) => ({
                    ...s,
                    assistantTrack: { text: d.text || acc, cutMark: '', ghost: '' },
                  }))
                  void refreshHistory()
                }
              }
            }
            return { ok: true }
          } catch (err) {
            if (reqCtrl && reqCtrl.signal.aborted && reqCtrl.signal.reason === 'chat-stream-timeout') {
              store.setState((s) => ({
                ...s,
                assistantTrack: { text: '对话请求超时已自动释放，请重试。', cutMark: '', ghost: '' },
              }))
              void refreshHistory()
            }
            /* otherwise ignore user barge-in / client-aborted turn cleanly */
            return { ok: false, error: err instanceof Error ? err.message : String(err) }
          } finally {
            if (reqTimeout) clearTimeout(reqTimeout)
            if (reqCtrl) hostAudio.activeChatAbortControllers.delete(reqCtrl)
            if (hostAudio.activeChatAbortControllers.size === 0) {
              hostAudio.isThinking = false
              hostAudio.thinkingStartedAt = 0
              if (!hostAudio.isSpeaking) {
                void flushPendingQueuedTurns()
              }
            }
          }
        }

        const triggerBargeInNow = async () => {
          const st = store.getState()
          const fullText = st.assistantTrack.text || ''
          const subPlayed = hostAudio.completedSubtitleSentences.join('')
          const playedText =
            subPlayed && fullText && fullText.startsWith(subPlayed) ? subPlayed : fullText
          /* Milestone 1.1: Abort all active chat requests, immediately clear isThinking & pending queues, notify backend playback stopped, sync nextGeneration & restore voiceState! */
          for (const c of [...hostAudio.activeChatAbortControllers]) {
            try { c.abort('user-ui-barge-in') } catch {}
          }
          hostAudio.activeChatAbortControllers.clear()
          hostAudio.isThinking = false
          hostAudio.thinkingStartedAt = 0
          pendingQueuedTurns.length = 0
          pendingMergedTexts.length = 0
          if (mergeFlushTimer) { clearTimeout(mergeFlushTimer); mergeFlushTimer = null }
          stopMainTts(hostAudio.generation + 1)
          void fetch('/amadeus-studio/api/playback/progress', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ speaking: false, generation: hostAudio.generation }),
          }).catch(() => {})
          store.setState((s) => ({
            ...s,
            voiceState: 'yield',
            assistantTrack: {
              text: playedText,
              cutMark: '已说到此处 · 已被你打断',
              ghost: fullText.length > playedText.length ? fullText.slice(playedText.length) : '',
            },
          }))
          try {
            const resp = await fetch('/amadeus-studio/api/barge-in', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                reason: 'user-ui-stop',
                utteranceId: st.activeUtteranceId,
                generation: st.generation,
                playedText,
              }),
            })
            const data = resp.ok ? await resp.json().catch(() => null) : null
            if (data && typeof data.nextGeneration === 'number') {
              hostAudio.generation = Math.max(hostAudio.generation, data.nextGeneration)
            }
            store.setState((s) => ({
              ...s,
              generation: hostAudio.generation,
              voiceState: s.voiceCallActive ? 'listen' : 'idle',
            }))
            void refreshHistory()
          } catch {
            store.setState((s) => ({
              ...s,
              voiceState: s.voiceCallActive ? 'listen' : 'idle',
            }))
          }
        }

        const resolvingApprovalIds = new Set()

        const resolveNativeApproval = async (approval, decision, steerText) => {
          const aid = approval && typeof approval.approvalId === 'string' ? approval.approvalId : ''
          if (!aid || resolvingApprovalIds.has(`nat:${aid}`)) return
          resolvingApprovalIds.add(`nat:${aid}`)
          /* M2-G0: Optimistically remove clicked approval immediately so repeated clicks cannot jam UI. */
          store.setState((s) => ({
            ...s,
            pendingApprovals: Array.isArray(s.pendingApprovals)
              ? s.pendingApprovals.filter((a) => a && a.approvalId !== aid)
              : [],
          }))
          let ok = false
          try {
            const resp = await fetch('/amadeus-studio/api/dsh/approvals/resolve', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                approvalId: aid,
                decision,
                ...(steerText ? { steerText } : {}),
              }),
            })
            ok = Boolean(resp && resp.ok)
          } catch {} finally {
            resolvingApprovalIds.delete(`nat:${aid}`)
            /* M2-G0: Always resync state even on 404/409 so expired/stale popups deterministically vanish. */
            void refreshAllState()
          }
          return { ok }
        }

        const resolvingQuestionIds = new Set()

        const submitMirrorQuestionAnswer = async (questionRecord, answers) => {
          const qid = questionRecord && typeof questionRecord.questionId === 'string' ? questionRecord.questionId : ''
          if (!qid || resolvingQuestionIds.has(qid)) return { ok: false }
          resolvingQuestionIds.add(qid)
          store.setState((s) => ({
            ...s,
            pendingUserQuestions: Array.isArray(s.pendingUserQuestions)
              ? s.pendingUserQuestions.filter((q) => q && q.questionId !== qid)
              : [],
          }))
          let ok = false
          try {
            const resp = await fetch('/amadeus-studio/api/dsh/questions/answer', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                questionId: qid,
                answers: Array.isArray(answers) ? answers : [],
                answeredBy: 'user-ui',
              }),
            })
            ok = Boolean(resp && resp.ok)
          } catch {} finally {
            resolvingQuestionIds.delete(qid)
            void refreshAllState()
          }
          return { ok }
        }

        const switchAmadeusPermissionPreset = async (preset) => {
          if (!preset) return
          try {
            const res = await fetch('/amadeus-studio/api/dsh/permissions', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ target: 'amadeus', preset }),
            })
            if (res.ok) {
              void refreshAllState()
            }
          } catch {}
        }

        const fetchTimelineForSession = async (sessionId) => {
          try {
            const q = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
            const r = await fetch(`/amadeus-studio/api/dsh/timeline${q}`)
            const j = await r.json().catch(() => null)
            if (r.ok && j && j.ok) {
              store.setState((s) => ({
                ...s,
                inspectedSessionId: sessionId || j.sessionId || s.inspectedSessionId,
                timelineData: j,
                timelineBySession: { ...(s.timelineBySession || {}), ...(j.bySession || {}), ...(j.sessionId ? { [j.sessionId]: j } : {}) },
              }))
            }
          } catch {}
        }

        const resolveCheckpointCard = async (cp, decision, steerText) => {
          const cid = cp && typeof cp.checkpointId === 'string' ? cp.checkpointId : ''
          if (!cid || resolvingApprovalIds.has(`cp:${cid}`)) return
          resolvingApprovalIds.add(`cp:${cid}`)
          /* M2-G0: Optimistically dismiss checkpoint card immediately so stale/expired cards cannot stick. */
          store.setState((s) => {
            const prevWs = s.serverState && s.serverState.sharedWorkspace
            if (!prevWs || !Array.isArray(prevWs.pendingCheckpoints)) return s
            return {
              ...s,
              serverState: {
                ...s.serverState,
                sharedWorkspace: {
                  ...prevWs,
                  pendingCheckpoints: prevWs.pendingCheckpoints.filter((item) => item && item.checkpointId !== cid),
                },
              },
            }
          })
          let ok = false
          try {
            const resp = await fetch('/amadeus-studio/api/workspace/checkpoint/resolve', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                checkpointId: cid,
                decision,
                ...(steerText ? { steerText } : {}),
                expectedGeneration: cp.generation,
                expectedFrameRevision: cp.frameRevision,
              }),
            })
            ok = Boolean(resp && resp.ok)
          } catch {} finally {
            resolvingApprovalIds.delete(`cp:${cid}`)
            /* M2-G0: Always resync state even on 404/409 so stale checkpoints never linger in UI. */
            void refreshAllState()
          }
          return { ok }
        }

        const toggleDnd = async () => {
          const next = !store.getState().dnd
          store.setState({ dnd: next })
          try {
            await fetch('/amadeus-studio/api/settings', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ doNotDisturb: next }),
            })
          } catch {}
        }

        const toggleTtsEnabled = async () => {
          const next = store.getState().ttsEnabled === false
          store.setState({ ttsEnabled: next })
          if (!next) {
            stopMainTts(hostAudio.generation + 1)
          }
          try {
            await fetch('/amadeus-studio/api/settings', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ttsEnabled: next }),
            })
          } catch {}
        }

        const toggleScreenObserve = async () => {
          const next = !store.getState().screenObserving
          store.setState({ screenObserving: next })
          try {
            if (!next) {
              await fetch('/amadeus-studio/api/sensory/screen/stop', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason: 'user-ui-stop-screen' }),
              })
            } else {
              const r = await fetch('/amadeus-studio/api/sensory/screen/start', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
              })
              const j = await r.json().catch(() => null)
              if (!r.ok || !j || !j.ok) {
                store.setState({ screenObserving: false })
              }
            }
            void refreshAllState()
          } catch {
            store.setState({ screenObserving: false })
          }
        }

        /* Item B: Bidirectional Vision target controls wired to /api/vision/windows, /api/vision/window/{attach,detach} & /api/vision/region. */
        const fetchVisionWindows = async () => {
          try {
            const r = await fetch('/amadeus-studio/api/vision/windows')
            const j = await r.json().catch(() => null)
            if (r.ok && j && j.ok && Array.isArray(j.windows)) {
              store.setState({ visionWindowsList: j.windows })
              return j.windows
            }
          } catch {}
          return []
        }

        const attachVisionWindow = async (hwnd, title) => {
          try {
            const r = await fetch('/amadeus-studio/api/vision/window/attach', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ hwnd, title }),
            })
            const j = await r.json().catch(() => null)
            if (r.ok && j && j.ok) {
              store.setState({ activeVisionWindowNodeId: j.nodeId || null, activeVisionWindowTitle: title || hwnd })
              void refreshAllState()
              return j
            }
          } catch {}
          return { ok: false }
        }

        const detachVisionWindow = async (nodeId) => {
          if (!nodeId) return { ok: false }
          try {
            const r = await fetch('/amadeus-studio/api/vision/window/detach', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ nodeId }),
            })
            const j = await r.json().catch(() => null)
            if (r.ok && j && j.ok) {
              store.setState({ activeVisionWindowNodeId: null, activeVisionWindowTitle: '' })
              void refreshAllState()
              return j
            }
          } catch {}
          return { ok: false }
        }

        const applyVisionRegion = async (regionCfg) => {
          try {
            const r = await fetch('/amadeus-studio/api/vision/region', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(regionCfg || {}),
            })
            const j = await r.json().catch(() => null)
            if (r.ok && j && j.ok) {
              store.setState({ activeVisionRegion: j.targetBinding?.region || null })
              void refreshAllState()
              return j
            }
          } catch {}
          return { ok: false }
        }

        const toggleVideoCall = async () => {
          const next = !store.getState().videoCallActive
          store.setState({ videoCallActive: next })
          try {
            if (!next) {
              await fetch('/amadeus-studio/api/sensory/video/stop', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason: 'user-ui-stop-video' }),
              })
            } else {
              const r = await fetch('/amadeus-studio/api/sensory/video/start', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cameraIndex: 0 }),
              })
              const j = await r.json().catch(() => null)
              if (!r.ok || !j || !j.ok) {
                store.setState({ videoCallActive: false })
              }
            }
            void refreshAllState()
          } catch {
            store.setState({ videoCallActive: false })
          }
        }

        const launchDeskPetMode = async () => {
          try {
            const r = await fetch('/amadeus-studio/api/pet/launch', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({}),
            })
            const j = await r.json().catch(() => null)
            if (r.ok && j && j.ok) {
              store.setState({ petOverlayOpen: false, petModeLabel: j.mode || 'winforms-edgewebview2-layered-transparent' })
              return
            }
            if (j && j.error) {
              store.setState((s) => ({
                ...s,
                assistantTrack: { text: `独立桌宠启动异常（已切入内置浮层）：${String(j.error).slice(0, 160)}`, cutMark: '', ghost: '' },
              }))
            }
          } catch (err) {
            store.setState((s) => ({
              ...s,
              assistantTrack: { text: `独立桌宠请求失败：${err instanceof Error ? err.message : String(err)}`, cutMark: '', ghost: '' },
            }))
          }
          /* Explicit honest in-DSH pure Desk-Pet overlay fallback when native host is unavailable. */
          store.setState((s) => ({
            ...s,
            petOverlayOpen: !s.petOverlayOpen,
            petModeLabel: 'in-dsh-overlay-fallback',
          }))
        }

        const captureNativeCameraOnce = async () => {
          try {
            const r = await fetch('/amadeus-studio/api/vision/capture-native', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ cameraIndex: 0 }),
            })
            const j = await r.json().catch(() => null)
            if (r.ok && j && j.ok && j.summary) {
              store.setState((s) => ({
                ...s,
                assistantTrack: { text: `刚看了一眼摄像头：${j.summary}`, cutMark: '', ghost: '' },
              }))
              void refreshAllState()
            }
          } catch {}
        }

        const submitVisionImageFile = (file) => {
          if (!file || typeof FileReader === 'undefined') return
          const reader = new FileReader()
          reader.onload = () => {
            const dataUrl = typeof reader.result === 'string' ? reader.result : ''
            if (!dataUrl.startsWith('data:image/')) return
            void fetch('/amadeus-studio/api/vision/frame', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ imageDataUrl: dataUrl, width: 960, height: 640 }),
            })
              .then((r) => (r.ok ? r.json() : null))
              .then((j) => {
                if (j && j.ok && j.summary) {
                  store.setState((s) => ({
                    ...s,
                    assistantTrack: { text: `已观察这张图片：${j.summary}`, cutMark: '', ghost: '' },
                  }))
                  void refreshAllState()
                }
              })
              .catch(() => {})
          }
          reader.readAsDataURL(file)
        }

        const refreshHistory = async () => {
          try {
            const r = await fetch('/amadeus-studio/api/chat/history?limit=120')
            const j = await r.json()
            if (j && j.ok && Array.isArray(j.entries)) {
              const lastUser = [...j.entries].reverse().find((e) => e.role === 'user')
              const lastAsst = [...j.entries].reverse().find((e) => e.role === 'assistant')
              store.setState((s) => ({
                ...s,
                history: j.entries,
                userTrack:
                  !s.userTrack.committed && !s.userTrack.partial && lastUser
                    ? { committed: lastUser.content, partial: '' }
                    : s.userTrack,
                assistantTrack:
                  !s.assistantTrack.text && lastAsst
                    ? {
                        text: lastAsst.interrupted && lastAsst.playedPrefix ? lastAsst.playedPrefix : lastAsst.content,
                        cutMark: lastAsst.interrupted ? '已说到此处 · 已被你打断' : '',
                        ghost: '',
                      }
                    : s.assistantTrack,
              }))
            }
          } catch {}
        }

        const refreshAllState = async () => {
          try {
            const curInspected = store.getState().inspectedSessionId || store.getState().activeSessionId || ''
            const tlUrl = curInspected
              ? `/amadeus-studio/api/dsh/timeline?sessionId=${encodeURIComponent(curInspected)}`
              : '/amadeus-studio/api/dsh/timeline'
            const [stRes, wsRes, topoRes, permRes, apprRes, qRes, tlRes] = await Promise.all([
              fetch('/amadeus-studio/api/state').then((r) => r.json()).catch(() => null),
              fetch('/amadeus-studio/api/dsh/workspaces').then((r) => r.json()).catch(() => null),
              fetch('/amadeus-studio/api/topology/runtime').then((r) => r.json()).catch(() => null),
              fetch('/amadeus-studio/api/dsh/permissions').then((r) => r.json()).catch(() => null),
              fetch('/amadeus-studio/api/dsh/approvals').then((r) => r.json()).catch(() => null),
              fetch('/amadeus-studio/api/dsh/questions').then((r) => r.json()).catch(() => null),
              fetch(tlUrl).then((r) => r.json()).catch(() => null),
            ])
            if (stRes && stRes.settings && typeof stRes.settings.vadThreshold === 'number' && Number.isFinite(stRes.settings.vadThreshold)) {
              hostAudio.vadThreshold = Math.max(0.004, Math.min(0.2, stRes.settings.vadThreshold))
            }
            store.setState((s) => ({
              ...s,
              serverState: stRes || s.serverState,
              readTaskIds:
                stRes && stRes.readTaskIds && typeof stRes.readTaskIds === 'object'
                  ? { ...(s.readTaskIds || {}), ...stRes.readTaskIds }
                  : s.readTaskIds,
              generation: stRes && typeof stRes.generation === 'number' ? stRes.generation : s.generation,
              dnd: stRes && stRes.settings ? Boolean(stRes.settings.doNotDisturb) : s.dnd,
              ttsEnabled:
                stRes && stRes.settings && typeof stRes.settings.ttsEnabled === 'boolean'
                  ? stRes.settings.ttsEnabled
                  : s.ttsEnabled,
              screenObserving:
                stRes && stRes.localCapabilities ? Boolean(stRes.localCapabilities.screenActive) : s.screenObserving,
              videoCallActive:
                stRes && stRes.localCapabilities ? Boolean(stRes.localCapabilities.videoActive) : s.videoCallActive,
              selectedWorkspaceId:
                s.selectedWorkspaceId || (stRes && stRes.settings && stRes.settings.defaultWorkspaceId) || '',
              workspaces: wsRes && Array.isArray(wsRes.workspaces) ? wsRes.workspaces : s.workspaces,
              sessions: wsRes && Array.isArray(wsRes.sessions) ? wsRes.sessions : s.sessions,
              activeSessionId:
                (stRes && stRes.sharedWorkspace && stRes.sharedWorkspace.activeClientSessionId) || s.activeSessionId,
              workspaceSpotlight: (stRes && stRes.workspaceSpotlight) || s.workspaceSpotlight,
              topologyRuntime: topoRes || s.topologyRuntime,
              permissionsCatalog: permRes && permRes.ok ? permRes : (stRes && stRes.permissions) || s.permissionsCatalog,
              pendingApprovals:
                apprRes && apprRes.ok && Array.isArray(apprRes.approvals)
                  ? apprRes.approvals
                  : (stRes && Array.isArray(stRes.pendingApprovals) ? stRes.pendingApprovals : s.pendingApprovals),
              pendingUserQuestions:
                qRes && qRes.ok && Array.isArray(qRes.questions)
                  ? qRes.questions
                  : (stRes && Array.isArray(stRes.pendingUserQuestions) ? stRes.pendingUserQuestions : s.pendingUserQuestions),
              timelineData: tlRes && tlRes.ok ? tlRes : (stRes && stRes.timeline) || s.timelineData,
              timelineBySession: {
                ...(s.timelineBySession || {}),
                ...(tlRes && tlRes.bySession ? tlRes.bySession : {}),
              },
            }))
          } catch {}
        }

        /* Single lifecycle-bound effect: manages postMessage audio bridge, single EventSource, and complete zero-leak teardown.
         * Note: ctx.sidebarRightTabs.register is intentionally registered at apply() top-level (NOT inside this effect),
         * strictly following DSH dsh-client-ui-sidebar-right/src/client/index.ts:108-114. */
        ctx.effect(() => {
          let evSource = null
          let lastEventSeq = 0
          let sseReconnectTimer = null
          let sseReconnectAttempt = 0
          let effectDisposed = false

          const onMessage = (ev) => {
            if (typeof window !== 'undefined' && ev.origin && ev.origin !== window.location.origin) return
            const data = ev && ev.data
            if (!data || typeof data !== 'object') return
            if (data.type === 'amadeus:host-tts-enqueue') {
              enqueueTtsItem(data)
            } else if (data.type === 'amadeus:host-tts-stop') {
              stopMainTts(typeof data.nextGeneration === 'number' ? data.nextGeneration : hostAudio.generation + 1)
            } else if (data.type === 'amadeus:host-voice-start') {
              void startContinuousMic()
            } else if (data.type === 'amadeus:host-voice-stop') {
              stopContinuousMic()
            } else if (data.type === 'amadeus:open-session' && typeof data.sessionId === 'string') {
              openDshSession(data.sessionId)
            }
          }
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('message', onMessage)
          }

          const trackSeq = (e) => {
            const parsed = e && e.lastEventId ? Number(e.lastEventId) : 0
            if (Number.isInteger(parsed) && parsed > lastEventSeq) lastEventSeq = parsed
          }
          const addSseListener = (es, evName, fn) => {
            es.addEventListener(evName, (e) => {
              trackSeq(e)
              fn(e)
            })
          }
          const scheduleSseReconnect = () => {
            if (effectDisposed || sseReconnectTimer !== null) return
            const delayMs = Math.min(15000, 1000 * Math.pow(2, Math.min(sseReconnectAttempt, 4)))
            sseReconnectAttempt += 1
            sseReconnectTimer = setTimeout(() => {
              sseReconnectTimer = null
              if (!effectDisposed) connectEventStream()
            }, delayMs)
          }
          const connectEventStream = () => {
            if (effectDisposed || typeof EventSource !== 'function') return
            if (evSource) {
              try { evSource.close() } catch {}
              evSource = null
            }
            try {
              const url = lastEventSeq > 0 ? `/amadeus-studio/api/events?sinceSeq=${lastEventSeq}` : '/amadeus-studio/api/events'
              const es = new EventSource(url)
              evSource = es
              let syncUtteranceId = null
              let syncDeltaAcc = ''
              let syncDeltaSeq = 0
              let syncDoneSeen = false
              es.onopen = () => {
                sseReconnectAttempt = 0
              }
              es.onerror = () => {
                if (effectDisposed || evSource !== es) return
                try { es.close() } catch {}
                evSource = null
                scheduleSseReconnect()
              }
              addSseListener(es, 'cursor_gap', () => {
                void refreshAllState()
                void refreshHistory()
              })
              addSseListener(es, 'display_update', (e) => {
                try {
                  const d = JSON.parse(e.data)
                  if (d && d.viewModel) {
                    store.setState({
                      displayViewModel: d.viewModel,
                      displayActiveView: d.viewModel.activeView || store.getState().displayActiveView || 'topology',
                    })
                  }
                } catch {}
              })
              addSseListener(es, 'state', (e) => {
                try {
                  const st = JSON.parse(e.data)
                  if (st.localCapabilities && st.localCapabilities.audioOwnerClientId) {
                    hostAudio.audioOwnerClientId = st.localCapabilities.audioOwnerClientId
                  }
                  if (st.settings && typeof st.settings.vadThreshold === 'number' && Number.isFinite(st.settings.vadThreshold)) {
                    hostAudio.vadThreshold = Math.max(0.004, Math.min(0.2, st.settings.vadThreshold))
                  }
                  store.setState((s) => ({
                    ...s,
                    serverState: st,
                    displayViewModel: st.displayViewModel || s.displayViewModel,
                    workspaceSpotlight: st.workspaceSpotlight || s.workspaceSpotlight,
                    readTaskIds:
                      st.readTaskIds && typeof st.readTaskIds === 'object'
                        ? { ...(s.readTaskIds || {}), ...st.readTaskIds }
                        : s.readTaskIds,
                    generation: typeof st.generation === 'number' ? st.generation : s.generation,
                    dnd: st.settings ? Boolean(st.settings.doNotDisturb) : s.dnd,
                    ttsEnabled:
                      st.settings && typeof st.settings.ttsEnabled === 'boolean'
                        ? st.settings.ttsEnabled
                        : s.ttsEnabled,
                    screenObserving:
                      st.localCapabilities && typeof st.localCapabilities.screenActive === 'boolean'
                        ? st.localCapabilities.screenActive
                        : s.screenObserving,
                    videoCallActive:
                      st.localCapabilities && typeof st.localCapabilities.videoActive === 'boolean'
                        ? st.localCapabilities.videoActive
                        : s.videoCallActive,
                  }))
                } catch {}
              })
              addSseListener(es, 'audio_owner', (e) => {
                try {
                  const d = JSON.parse(e.data)
                  if (d && d.audioOwnerClientId) hostAudio.audioOwnerClientId = d.audioOwnerClientId
                } catch {}
              })
              addSseListener(es, 'focus_main_panel', () => {
                openAmadeusFullView()
              })
              addSseListener(es, 'chat_sync', (e) => {
                try {
                  const d = JSON.parse(e.data)
                  if (!d || d.sourceClientId === MAIN_CLIENT_ID) return
                  if (d.audioOwnerClientId) hostAudio.audioOwnerClientId = d.audioOwnerClientId
                  if (d.phase === 'user' && d.text) {
                    syncUtteranceId = d.utteranceId
                    syncDeltaAcc = ''
                    syncDeltaSeq = 0
                    syncDoneSeen = false
                    store.setState((s) => ({
                      ...s,
                      userTrack: { committed: d.text, partial: '' },
                      assistantTrack: { text: '', cutMark: '', ghost: '' },
                    }))
                  } else if (d.phase === 'step_commit' && typeof d.text === 'string' && d.text.trim()) {
                    const committedText = d.text.trim()
                    const committedId = d.segmentId || `seg-sync-${Date.now()}`
                    syncDeltaAcc = ''
                    store.setState((s) => {
                      const prevHist = Array.isArray(s.history) ? s.history : []
                      const exists = prevHist.some((h) => h && (h.entryId === committedId || h.segmentId === committedId))
                      const nextHist = exists
                        ? prevHist
                        : [...prevHist, { entryId: committedId, segmentId: committedId, role: 'assistant', content: committedText, recordedAt: Date.now() }]
                      return { ...s, history: nextHist, assistantTrack: { text: '', cutMark: '', ghost: '' } }
                    })
                    void refreshHistory()
                  } else if (d.phase === 'delta' && typeof d.delta === 'string') {
                    if (d.utteranceId !== syncUtteranceId) {
                      syncUtteranceId = d.utteranceId
                      syncDeltaAcc = ''
                      syncDeltaSeq = 0
                      syncDoneSeen = false
                    }
                    if (syncDoneSeen) return
                    if (typeof d.seq === 'number') {
                      if (d.seq <= syncDeltaSeq) return
                      syncDeltaSeq = d.seq
                    }
                    syncDeltaAcc += d.delta
                    store.setState((s) => ({ ...s, assistantTrack: { text: syncDeltaAcc, cutMark: '', ghost: '' } }))
                  } else if (d.phase === 'sentence' && (d.speechText || d.text)) {
                    const isMainOwner = !d.audioOwnerClientId || d.audioOwnerClientId === MAIN_CLIENT_ID
                    if (store.getState().ttsEnabled !== false && isMainOwner) {
                      enqueueTtsItem({
                        utteranceId: d.utteranceId,
                        index: d.index,
                        text: d.speechText || d.text,
                        subtitleText: d.subtitleText || d.text || '',
                        speechLanguage: typeof d.speechLanguage === 'string' ? d.speechLanguage : undefined,
                        generation: typeof d.generation === 'number' ? d.generation : hostAudio.generation,
                        playbackMode: 'fifo-overlap',
                      })
                    }
                  } else if (d.phase === 'done' && d.text) {
                    if (d.utteranceId === syncUtteranceId && syncDoneSeen) return
                    syncUtteranceId = d.utteranceId || syncUtteranceId
                    syncDoneSeen = true
                    syncDeltaAcc = d.text
                    store.setState((s) => ({ ...s, assistantTrack: { text: d.text, cutMark: '', ghost: '' } }))
                    void refreshHistory()
                  }
                } catch {}
              })
              addSseListener(es, 'avatar_action', (e) => {
                try {
                  const a = JSON.parse(e.data)
                  live2dCtrl.applyAction(a.expression, a.motion, a.actionId)
                } catch {}
              })
              addSseListener(es, 'session_action', () => {
                void refreshAllState()
              })
              addSseListener(es, 'asr_partial', (e) => {
                try {
                  const d = JSON.parse(e.data)
                  const liveInterim = typeof d.interimText === 'string' ? d.interimText : d.partial || ''
                  store.setState((s) => ({
                    ...s,
                    userTrack: {
                      committed: typeof d.committed === 'string' ? d.committed : s.userTrack.committed,
                      partial: liveInterim,
                    },
                  }))
                } catch {}
              })
              addSseListener(es, 'asr_committed', (e) => {
                try {
                  const d = JSON.parse(e.data)
                  store.setState((s) => ({
                    ...s,
                    userTrack: {
                      committed: typeof d.committed === 'string' ? d.committed : s.userTrack.committed,
                      partial: typeof d.interimText === 'string' ? d.interimText : '',
                    },
                  }))
                } catch {}
              })
              addSseListener(es, 'approval_update', (e) => {
                try {
                  const d = JSON.parse(e.data)
                  if (d && Array.isArray(d.approvals)) {
                    store.setState({ pendingApprovals: d.approvals })
                  }
                } catch {}
              })
              addSseListener(es, 'user_questions_update', (e) => {
                try {
                  const d = JSON.parse(e.data)
                  if (d && Array.isArray(d.questions)) {
                    store.setState({ pendingUserQuestions: d.questions })
                  }
                } catch {}
              })
              addSseListener(es, 'timeline_update', (e) => {
                try {
                  const d = JSON.parse(e.data)
                  if (d && d.sessionId) {
                    store.setState((s) => ({
                      ...s,
                      timelineData: d,
                      timelineBySession: { ...(s.timelineBySession || {}), [d.sessionId]: d },
                    }))
                  }
                } catch {}
              })
              addSseListener(es, 'proactive_speech', (e) => {
                try {
                  const d = JSON.parse(e.data)
                  if (!d || typeof d.text !== 'string' || !d.text.trim()) return
                  if (d.live2d) {
                    live2dCtrl.applyAction(d.live2d.expression, d.live2d.motion, d.actionId)
                  }
                  store.setState((s) => ({
                    ...s,
                    assistantTrack: { text: d.text, cutMark: '', ghost: '' },
                  }))
                  void refreshHistory()
                  const stNow = store.getState()
                  const userActivelySpeaking =
                    Boolean(stNow.voiceCallActive) &&
                    (Boolean(hostAudio.vadSpeechActive) || stNow.rmsUser >= Math.max((hostAudio.vadThreshold || 0.012) * 1.8, 0.025))
                  const isHighPriorityWatch = d.highPriority === true
                  const canSpeakProactive =
                    d.speakAloud &&
                    stNow.ttsEnabled !== false &&
                    (!d.audioOwnerClientId || d.audioOwnerClientId === MAIN_CLIENT_ID) &&
                    (isHighPriorityWatch || (!hostAudio.isThinking && !userActivelySpeaking))
                  if (!canSpeakProactive && d.speakAloud) {
                    console.info(
                      '[Amadeus][proactive-ui] skipped audio:',
                      JSON.stringify({
                        ttsEnabled: stNow.ttsEnabled !== false,
                        ownerMatch: !d.audioOwnerClientId || d.audioOwnerClientId === MAIN_CLIENT_ID,
                        isThinking: hostAudio.isThinking,
                        userActivelySpeaking,
                        rmsUser: stNow.rmsUser,
                        highPriority: isHighPriorityWatch,
                      }),
                    )
                  }
                  if (canSpeakProactive) {
                    const speechList =
                      Array.isArray(d.speechSentences) && d.speechSentences.length > 0
                        ? d.speechSentences
                        : Array.isArray(d.sentences) && d.sentences.length > 0
                          ? d.sentences
                          : [d.speechText || d.text]
                    const subList =
                      Array.isArray(d.sentences) && d.sentences.length > 0 ? d.sentences : [d.text]
                    const proUttId = d.utteranceId || `proactive-${Date.now()}`
                    speechList.forEach((sent, idx) => {
                      const clauseSpeechItemId =
                        Array.isArray(d.clauses) && d.clauses[idx] && typeof d.clauses[idx].speechItemId === 'string' && d.clauses[idx].speechItemId
                          ? d.clauses[idx].speechItemId
                          : `${proUttId}:${idx}`
                      enqueueTtsItem({
                        speechItemId: clauseSpeechItemId,
                        triggerSource: 'proactive',
                        allowReplay: Boolean(d.allowReplay),
                        utteranceId: proUttId,
                        index: idx,
                        text: String(sent || ''),
                        subtitleText: String(subList[idx] || d.text || ''),
                        speechLanguage: typeof d.speechLanguage === 'string' ? d.speechLanguage : undefined,
                        generation: typeof d.generation === 'number' ? d.generation : hostAudio.generation,
                        playbackMode: 'fifo-overlap',
                      })
                    })
                  }
                } catch {}
              })
            } catch {
              scheduleSseReconnect()
            }
          }
          connectEventStream()

          const onVisibilityChange = () => {
            if (effectDisposed) return
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
              if (!evSource || evSource.readyState === 2) {
                if (sseReconnectTimer !== null) {
                  clearTimeout(sseReconnectTimer)
                  sseReconnectTimer = null
                }
                sseReconnectAttempt = 0
                connectEventStream()
              }
              void refreshAllState()
            }
          }
          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibilityChange)
          }

          const onPasteImage = (ev) => {
            try {
              const items = ev && ev.clipboardData && ev.clipboardData.items
              if (!items) return
              for (let i = 0; i < items.length; i += 1) {
                const it = items[i]
                if (it && typeof it.type === 'string' && it.type.startsWith('image/')) {
                  const file = it.getAsFile && it.getAsFile()
                  if (file) submitVisionImageFile(file)
                  break
                }
              }
            } catch {}
          }
          let lastLeaseRenewAt = 0
          const renewAudioLeaseIfDue = () => {
            const now = Date.now()
            if (now - lastLeaseRenewAt < 8000) return
            if (!hostAudio.audioOwnerClientId || hostAudio.audioOwnerClientId === MAIN_CLIENT_ID) {
              lastLeaseRenewAt = now
              claimMainAudioOwner(false)
            }
          }
          const onUserGestureUnlockAudio = () => {
            const c = ensureMainAudioCtx()
            if (c && c.state === 'suspended') {
              try { void c.resume() } catch {}
            }
            renewAudioLeaseIfDue()
          }
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('paste', onPasteImage)
            window.addEventListener('pointerdown', onUserGestureUnlockAudio, { passive: true })
            window.addEventListener('keydown', onUserGestureUnlockAudio, { passive: true })
          }

          claimMainAudioOwner(false)
          void refreshAllState()
          void refreshHistory()

          return () => {
            effectDisposed = true
            if (sseReconnectTimer !== null) {
              clearTimeout(sseReconnectTimer)
              sseReconnectTimer = null
            }
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibilityChange)
            }
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
              window.removeEventListener('message', onMessage)
              window.removeEventListener('paste', onPasteImage)
              window.removeEventListener('pointerdown', onUserGestureUnlockAudio)
              window.removeEventListener('keydown', onUserGestureUnlockAudio)
            }
            if (evSource) {
              try { evSource.close() } catch {}
              evSource = null
            }
            stopContinuousMic()
            stopMainTts(hostAudio.generation)
            if (hostAudio.lipTimer) {
              clearInterval(hostAudio.lipTimer)
              hostAudio.lipTimer = null
            }
            live2dCtrl.dispose()
          }
        })

        function useAmadeusStore() {
          const [snap, setSnap] = React.useState(() => store.getState())
          React.useEffect(() => store.subscribe(setSnap), [])
          return snap
        }

        function buildWavePath(amp, phase, yCenter) {
          const pts = []
          const a = Math.max(1.2, Math.min(13, 1.5 + amp * 26))
          for (let x = 0; x <= 300; x += 12) {
            const env = Math.sin((x / 300) * Math.PI)
            const y = yCenter + Math.sin(x * 0.055 + phase) * a * env
            pts.push(`${x === 0 ? 'M' : 'L'}${x} ${y.toFixed(1)}`)
          }
          return pts.join(' ')
        }

        function renderInlineMarkdown(line, keyPrefix) {
          const str = String(line ?? '')
          if (!str) return null
          const out = []
          const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[([^\]\n]+)\]\(([^)\s]+)\))/g
          let lastIdx = 0
          let m = null
          let tokSeq = 0
          while ((m = tokenRe.exec(str)) !== null) {
            if (m.index > lastIdx) {
              out.push(str.slice(lastIdx, m.index))
            }
            const raw = m[0]
            const key = `${keyPrefix}-i${tokSeq++}`
            if (raw.startsWith('`') && raw.endsWith('`')) {
              out.push(h('code', { key }, raw.slice(1, -1)))
            } else if (raw.startsWith('**') && raw.endsWith('**')) {
              out.push(h('strong', { key }, raw.slice(2, -2)))
            } else if (raw.startsWith('*') && raw.endsWith('*')) {
              out.push(h('em', { key }, raw.slice(1, -1)))
            } else if (m[2] !== undefined && m[3] !== undefined) {
              const label = m[2]
              const href = m[3]
              if (/^https?:\/\//i.test(href)) {
                out.push(h('a', { key, href, target: '_blank', rel: 'noopener noreferrer' }, label))
              } else {
                out.push(`${label} (${href})`)
              }
            } else {
              out.push(raw)
            }
            lastIdx = m.index + raw.length
          }
          if (lastIdx < str.length) {
            out.push(str.slice(lastIdx))
          }
          return out.length === 1 ? out[0] : out
        }

        function renderSafeMarkdown(text) {
          const raw = String(text ?? '')
          if (!raw) return null
          const lines = raw.replace(/\r\n/g, '\n').split('\n')
          const blocks = []
          let i = 0
          let bSeq = 0
          while (i < lines.length) {
            const line = lines[i]
            if (line.trimStart().startsWith('```')) {
              const codeLines = []
              i += 1
              while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
                codeLines.push(lines[i])
                i += 1
              }
              if (i < lines.length) i += 1
              blocks.push(h('pre', { key: `md-pre-${bSeq++}` }, h('code', null, codeLines.join('\n'))))
              continue
            }
            if (!line.trim()) {
              i += 1
              continue
            }
            const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line)
            if (headingMatch) {
              const level = headingMatch[1].length
              const tag = level === 1 ? 'h1' : level === 2 ? 'h2' : level === 3 ? 'h3' : 'h4'
              blocks.push(h(tag, { key: `md-h-${bSeq++}` }, renderInlineMarkdown(headingMatch[2], `h${bSeq}`)))
              i += 1
              continue
            }
            if (/^\s*>\s?/.test(line)) {
              const qLines = []
              while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
                qLines.push(lines[i].replace(/^\s*>\s?/, ''))
                i += 1
              }
              blocks.push(h('blockquote', { key: `md-q-${bSeq++}` }, renderInlineMarkdown(qLines.join('\n'), `q${bSeq}`)))
              continue
            }
            if (/^\s*[-*•]\s+/.test(line)) {
              const items = []
              while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
                const body = lines[i].replace(/^\s*[-*•]\s+/, '')
                items.push(h('li', { key: `md-ul-${bSeq}-${items.length}` }, renderInlineMarkdown(body, `ul${bSeq}-${items.length}`)))
                i += 1
              }
              blocks.push(h('ul', { key: `md-u-${bSeq++}` }, ...items))
              continue
            }
            if (/^\s*\d+\.\s+/.test(line)) {
              const items = []
              while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
                const body = lines[i].replace(/^\s*\d+\.\s+/, '')
                items.push(h('li', { key: `md-ol-${bSeq}-${items.length}` }, renderInlineMarkdown(body, `ol${bSeq}-${items.length}`)))
                i += 1
              }
              blocks.push(h('ol', { key: `md-o-${bSeq++}` }, ...items))
              continue
            }
            const paraLines = []
            while (
              i < lines.length &&
              lines[i].trim() &&
              !lines[i].trimStart().startsWith('```') &&
              !/^(#{1,4})\s+/.test(lines[i]) &&
              !/^\s*>\s?/.test(lines[i]) &&
              !/^\s*[-*•]\s+/.test(lines[i]) &&
              !/^\s*\d+\.\s+/.test(lines[i])
            ) {
              paraLines.push(lines[i])
              i += 1
            }
            blocks.push(
              h('p', { key: `md-p-${bSeq++}` }, renderInlineMarkdown(paraLines.join('\n'), `p${bSeq}`)),
            )
          }
          return h('div', { className: 'ama-md' }, ...blocks)
        }

        /* HF-2: Module-level persistent draft store surviving React unmount/remount across panel switches.
         * Stores ONLY unsent UI text/question/steer drafts (never secrets/tokens) in memory Map + sessionStorage/localStorage. */
        const DRAFT_SECRET_RE = /(?:\bsk-[a-zA-Z0-9_-]{12,}\b|\bgh[pousr]_[a-zA-Z0-9]{16,}\b|\bgithub_pat_[a-zA-Z0-9_]{20,}\b|\bxox[baprs]-[a-zA-Z0-9-]{10,}\b|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{12,}|\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|secret|token)\s*[:=]\s*[^\s,;"'）】]{4,}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/i
        const amadeusDraftMemory = new Map()
        const getDraftStorageKey = (formKey) => `amadeus:draft:${String(formKey || 'studio')}`
        const makeEmptyDraft = () => ({ inputText: '', steerDraft: '', questionDrafts: {}, modifyOpen: false })
        const purgePersistedDraftStorage = (sk) => {
          amadeusDraftMemory.delete(sk)
          try {
            if (typeof sessionStorage !== 'undefined' && sessionStorage) sessionStorage.removeItem(sk)
          } catch {}
          try {
            if (typeof localStorage !== 'undefined' && localStorage) localStorage.removeItem(sk)
          } catch {}
        }
        const readPersistedDraft = (formKey) => {
          const sk = getDraftStorageKey(formKey)
          if (amadeusDraftMemory.has(sk)) return amadeusDraftMemory.get(sk)
          let raw = null
          try {
            if (typeof sessionStorage !== 'undefined' && sessionStorage) raw = sessionStorage.getItem(sk)
          } catch {}
          if (!raw) {
            try {
              if (typeof localStorage !== 'undefined' && localStorage) raw = localStorage.getItem(sk)
            } catch {}
          }
          if (raw) {
            try {
              if (DRAFT_SECRET_RE.test(raw)) {
                purgePersistedDraftStorage(sk)
              } else {
                const parsed = JSON.parse(raw)
                if (parsed && typeof parsed === 'object') {
                  const safe = {
                    inputText: typeof parsed.inputText === 'string' ? parsed.inputText : '',
                    steerDraft: typeof parsed.steerDraft === 'string' ? parsed.steerDraft : '',
                    questionDrafts: parsed.questionDrafts && typeof parsed.questionDrafts === 'object' ? parsed.questionDrafts : {},
                    modifyOpen: Boolean(parsed.modifyOpen),
                  }
                  amadeusDraftMemory.set(sk, safe)
                  return safe
                }
              }
            } catch {}
          }
          const empty = makeEmptyDraft()
          amadeusDraftMemory.set(sk, empty)
          return empty
        }
        const writePersistedDraftPatch = (formKey, patch) => {
          const sk = getDraftStorageKey(formKey)
          const prev = readPersistedDraft(formKey)
          const next = { ...prev, ...patch }
          const serialized = JSON.stringify(next)
          /* Mechanical secret guard BEFORE mutating memory or storage: purge prior keystroke prefixes too! */
          if (DRAFT_SECRET_RE.test(serialized)) {
            purgePersistedDraftStorage(sk)
            return makeEmptyDraft()
          }
          amadeusDraftMemory.set(sk, next)
          try {
            if (typeof sessionStorage !== 'undefined' && sessionStorage) sessionStorage.setItem(sk, serialized)
          } catch {}
          try {
            if (typeof localStorage !== 'undefined' && localStorage) localStorage.setItem(sk, serialized)
          } catch {}
          return next
        }
        const clearPersistedDraftFieldIfMatch = (formKey, field, expectedTrimmed) => {
          const cur = readPersistedDraft(formKey)
          if (typeof cur[field] === 'string' && cur[field].trim() === expectedTrimmed) {
            writePersistedDraftPatch(formKey, { [field]: '' })
          }
        }
        try {
          if (typeof window !== 'undefined' && window && window.__AMADEUS_ENABLE_TEST_HOOK__ === true) {
            Object.defineProperty(window, '__AMADEUS_TEST_STORE__', {
              value: store,
              configurable: true,
              enumerable: false,
            })
          }
        } catch {}

        /* Shared Native Amadeus Workspace Surface (renders f-studio, f-sidebar, or f-ambient-open without any iframe). */
        function AmadeusSurface(props) {
          const form = (props && props.form) || 'studio'
          const onCollapse = props && props.onCollapse
          const st = useAmadeusStore()
          const initDraft = React.useMemo(() => readPersistedDraft(form), [form])
          const [inputText, setInputTextRaw] = React.useState(() => initDraft.inputText || '')
          const setInputText = React.useCallback(
            (nextOrFn) => {
              setInputTextRaw((prev) => {
                const val = typeof nextOrFn === 'function' ? nextOrFn(prev) : nextOrFn
                const str = typeof val === 'string' ? val : ''
                writePersistedDraftPatch(form, { inputText: str })
                return str
              })
            },
            [form],
          )
          const [inspOpen, setInspOpen] = React.useState(false)
          const [inspView, setInspView] = React.useState('workbench')
          const [dragOver, setDragOver] = React.useState(false)
          const [triggerMenu, setTriggerMenu] = React.useState(null)
          const [triggerItems, setTriggerItems] = React.useState([])
          const [triggerIdx, setTriggerIdx] = React.useState(0)
          const inputElRef = React.useRef(null)
          const [timelineDrawerOpen, setTimelineDrawerOpen] = React.useState(false)
          const [inspectedGoalId, setInspectedGoalId] = React.useState(null)
          const [overflowOpen, setOverflowOpen] = React.useState(false)
          const [convOpen, setConvOpen] = React.useState(true)
          const [approvalIdx, setApprovalIdx] = React.useState(0)
          const [approvalCollapsed, setApprovalCollapsed] = React.useState(false)
          const [questionIdx, setQuestionIdx] = React.useState(0)
          const [questionCollapsed, setQuestionCollapsed] = React.useState(false)
          const [questionDrafts, setQuestionDraftsRaw] = React.useState(() => initDraft.questionDrafts || {})
          const setQuestionDrafts = React.useCallback(
            (nextOrFn) => {
              setQuestionDraftsRaw((prev) => {
                const val = typeof nextOrFn === 'function' ? nextOrFn(prev) : nextOrFn
                const obj = val && typeof val === 'object' ? val : {}
                writePersistedDraftPatch(form, { questionDrafts: obj })
                return obj
              })
            },
            [form],
          )
          const [modifyOpen, setModifyOpenRaw] = React.useState(() => Boolean(initDraft.modifyOpen))
          const setModifyOpen = React.useCallback(
            (nextOrFn) => {
              setModifyOpenRaw((prev) => {
                const val = typeof nextOrFn === 'function' ? Boolean(nextOrFn(prev)) : Boolean(nextOrFn)
                writePersistedDraftPatch(form, { modifyOpen: val })
                return val
              })
            },
            [form],
          )
          const [steerDraft, setSteerDraftRaw] = React.useState(() => initDraft.steerDraft || '')
          const setSteerDraft = React.useCallback(
            (nextOrFn) => {
              setSteerDraftRaw((prev) => {
                const val = typeof nextOrFn === 'function' ? nextOrFn(prev) : nextOrFn
                const str = typeof val === 'string' ? val : ''
                writePersistedDraftPatch(form, { steerDraft: str })
                return str
              })
            },
            [form],
          )
          React.useEffect(() => {
            const d = readPersistedDraft(form)
            setInputTextRaw(d.inputText || '')
            setSteerDraftRaw(d.steerDraft || '')
            setQuestionDraftsRaw(d.questionDrafts || {})
            setModifyOpenRaw(Boolean(d.modifyOpen))
          }, [form])
          const stageHostRef = React.useRef(null)

          /* Plan B′ (D5) Dual-Surface Adaptive Opener:
           * On a mounted DSH session page -> opens native ctx.sidebarRight tab;
           * On standalone Amadeus main page -> opens built-in collapsible Plan B′ 4-zone workbench / on-demand display drawer. */
          const openDisplayView = React.useCallback(
            (viewKind, toggleWhenOpen) => {
              const allowed = ['workbench', 'topology', 'cua', 'reports']
              const targetView = allowed.includes(viewKind) ? viewKind : 'workbench'
              const tabKind = targetView === 'cua' ? 'amadeus-cua' : targetView === 'reports' ? 'amadeus-reports' : 'amadeus-topology'
              if (targetView === 'topology' || targetView === 'cua' || targetView === 'reports') {
                store.setState({ displayActiveView: targetView })
              }
              const sr = getService('sidebarRight')
              const mountedSid =
                sr && sr.mounted && typeof sr.mounted.getSnapshot === 'function'
                  ? sr.mounted.getSnapshot()
                  : null
              if (form !== 'studio' && sr && mountedSid && (targetView === 'topology' || targetView === 'cua' || targetView === 'reports')) {
                try {
                  if (typeof sr.openTab === 'function') {
                    sr.openTab(tabKind)
                    return
                  }
                  if (typeof sr.openTabIn === 'function') {
                    sr.openTabIn(mountedSid, tabKind)
                    return
                  }
                } catch (err) {
                  console.warn('[Amadeus][sidebarRight] native openTab failed, falling back to drawer:', err)
                }
              }
              if (toggleWhenOpen && inspOpen && inspView === targetView) {
                setInspOpen(false)
                return
              }
              setInspView(targetView)
              setInspOpen(true)
            },
            [form, inspOpen, inspView],
          )

          const insertTextIntoInput = React.useCallback((snippet) => {
            if (!snippet) return
            setInputText((prev) => {
              const sep = prev && !/\s$/.test(prev) && !snippet.startsWith('\n') ? ' ' : ''
              return `${prev}${sep}${snippet}`
            })
            setTimeout(() => {
              try {
                if (inputElRef.current && typeof inputElRef.current.focus === 'function') inputElRef.current.focus()
              } catch {}
            }, 0)
          }, [])

          const refreshTriggerMenuFor = React.useCallback(
            (val, cursorPos) => {
              const parsed = parseInputTriggerQuery(val, cursorPos)
              if (!parsed) {
                setTriggerMenu(null)
                setTriggerItems([])
                setTriggerIdx(0)
                return
              }
              setTriggerMenu(parsed)
              setTriggerIdx(0)
              if (parsed.kind === 'slash') {
                const q = parsed.query
                const list = AMADEUS_SLASH_COMMANDS.filter(
                  (c) => !q || c.cmd.toLowerCase().includes(q) || c.label.toLowerCase().includes(q),
                ).map((c) => ({
                  kind: 'slash',
                  id: c.cmd,
                  label: c.cmd.trim(),
                  desc: c.label,
                  insertText: c.cmd,
                }))
                setTriggerItems(list)
                return
              }
              /* @ reference completion: instant local sessions + async workspace files/resources from /api/dsh/references */
              const q = parsed.query
              const localSessions = (Array.isArray(st.sessions) ? st.sessions : [])
                .filter((s) => s && s.sessionId && (!q || String(s.title || s.sessionId).toLowerCase().includes(q)))
                .slice(0, 8)
                .map((s) => ({
                  kind: 'session',
                  id: s.sessionId,
                  label: `会话 · ${String(s.title || s.sessionId).slice(0, 42)}`,
                  desc: s.sessionId.slice(0, 14),
                  insertText: formatSessionReferenceMention(s.sessionId, s.title || s.sessionId),
                }))
              setTriggerItems(localSessions)
              const qs = new URLSearchParams()
              if (q) qs.set('q', q)
              if (st.selectedWorkspaceId) qs.set('workspaceId', st.selectedWorkspaceId)
              void fetch(`/amadeus-studio/api/dsh/references?${qs.toString()}`)
                .then((r) => (r.ok ? r.json() : null))
                .then((j) => {
                  if (!j || !j.ok) return
                  const merged = [
                    ...(Array.isArray(j.sessions) ? j.sessions : []).map((x) => ({
                      kind: 'session',
                      id: `s:${x.id}`,
                      label: `会话 · ${x.label}`,
                      desc: 'DSH Session',
                      insertText: x.insertText,
                    })),
                    ...(Array.isArray(j.files) ? j.files : []).map((x) => ({
                      kind: 'file',
                      id: `f:${x.id}`,
                      label: `文件 · ${x.label}`,
                      desc: 'Workspace File',
                      insertText: x.insertText,
                    })),
                    ...(Array.isArray(j.resources) ? j.resources : []).map((x) => ({
                      kind: 'resource',
                      id: `r:${x.id}`,
                      label: `资源 · ${x.label}`,
                      desc: 'Right Sidebar',
                      insertText: x.insertText,
                    })),
                  ]
                  if (merged.length > 0) setTriggerItems(merged.slice(0, 18))
                })
                .catch(() => {})
            },
            [st.sessions, st.selectedWorkspaceId],
          )

          const executeSlashCommand = React.useCallback(
            (cmdStr) => {
              const trimmed = String(cmdStr || '').trim()
              if (trimmed === '/topology') {
                openDisplayView('topology', false)
                setInputText('')
                return true
              }
              if (trimmed === '/cua') {
                openDisplayView('cua', false)
                setInputText('')
                return true
              }
              if (trimmed === '/reports') {
                openDisplayView('reports', false)
                setInputText('')
                return true
              }
              if (trimmed === '/stop') {
                setInputText('')
                void triggerBargeInNow()
                return true
              }
              if (trimmed === '/mute') {
                setInputText('')
                if (st.ttsEnabled !== false) void toggleTtsEnabled()
                return true
              }
              if (trimmed === '/unmute') {
                setInputText('')
                if (st.ttsEnabled === false) void toggleTtsEnabled()
                return true
              }
              if (trimmed === '/clear') {
                setInputText('')
                return true
              }
              if (trimmed === '/compact') {
                setInputText('')
                const sid = st.activeSessionId || (st.serverState && st.serverState.nativeRouter && st.serverState.nativeRouter.sessionId)
                if (sid) {
                  void fetch('/amadeus-studio/api/dsh/session/compact', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sessionId: sid }),
                  }).catch(() => {})
                }
                return true
              }
              return false
            },
            [openDisplayView, st.activeSessionId, st.serverState, st.ttsEnabled],
          )

          const applyTriggerItem = React.useCallback(
            (item) => {
              if (!item || !triggerMenu) return
              if (item.kind === 'slash' && !item.insertText.endsWith(' ')) {
                setTriggerMenu(null)
                setTriggerItems([])
                if (executeSlashCommand(item.insertText)) return
              }
              setInputText((prev) => {
                const head = prev.slice(0, triggerMenu.start)
                const tail = prev.slice(triggerMenu.end)
                const spacer = item.insertText.endsWith(' ') ? '' : ' '
                return `${head}${item.insertText}${spacer}${tail}`
              })
              setTriggerMenu(null)
              setTriggerItems([])
              setTimeout(() => {
                try {
                  if (inputElRef.current && typeof inputElRef.current.focus === 'function') inputElRef.current.focus()
                } catch {}
              }, 0)
            },
            [triggerMenu, executeSlashCommand],
          )

          const l2dFile =
            (st.serverState && st.serverState.localCapabilities && st.serverState.localCapabilities.live2dReady
              ? st.serverState.localCapabilities.live2dModelFile
              : null) || null

          React.useEffect(() => {
            if (stageHostRef.current && l2dFile) {
              void live2dCtrl.mountInto(stageHostRef.current, l2dFile)
            }
          }, [l2dFile, form])

          const checkpoints =
            (st.serverState &&
              st.serverState.sharedWorkspace &&
              Array.isArray(st.serverState.sharedWorkspace.pendingCheckpoints)
              ? st.serverState.sharedWorkspace.pendingCheckpoints
              : []
            ).filter((c) => !st.dismissedCardIds.includes(c.checkpointId))

          const nativeApprovals = Array.isArray(st.pendingApprovals)
            ? st.pendingApprovals.filter((a) => a && a.status === 'pending')
            : []

          const unifiedApprovals = [
            ...nativeApprovals.map((a) => ({ kind: 'native', id: a.approvalId, raw: a })),
            ...checkpoints.map((c) => ({ kind: 'checkpoint', id: c.checkpointId, raw: c })),
          ]
          const activeApproval =
            unifiedApprovals.length > 0
              ? unifiedApprovals[Math.min(approvalIdx, unifiedApprovals.length - 1)]
              : null

          const openQuestions = Array.isArray(st.pendingUserQuestions)
            ? st.pendingUserQuestions.filter((q) => q && (q.state === 'open' || q.state === 'pending'))
            : []
          const activeQuestion =
            openQuestions.length > 0
              ? openQuestions[Math.min(questionIdx, openQuestions.length - 1)]
              : null

          const reactGoals =
            st.serverState && Array.isArray(st.serverState.reactGoals) ? st.serverState.reactGoals : []
          const readTaskMap = st.readTaskIds && typeof st.readTaskIds === 'object' ? st.readTaskIds : {}
          const isTaskRead = (item) => {
            if (!item || !item.done) return false
            if (readTaskMap[item.id]) return true
            if (item.goalId && readTaskMap[`goal:${item.goalId}`]) return true
            if (item.sessionId && readTaskMap[`sess:${item.sessionId}`]) return true
            return false
          }
          /* 015-1: Single-card aggregation — collect all sessionIds and boundTaskIds owned by ReAct goals
             so [ReAct x/y] sub-steps and [Amadeus] [ReAct ...] worker sessions stay folded inside the goal drawer. */
          const goalLinkedSessionIds = new Set()
          const goalBoundTaskIds = new Set()
          for (const g of reactGoals) {
            if (!g) continue
            if (g.activeWorkerSessionId) goalLinkedSessionIds.add(String(g.activeWorkerSessionId))
            if (Array.isArray(g.linkedSessions)) {
              for (const sid of g.linkedSessions) if (sid) goalLinkedSessionIds.add(String(sid))
            }
            if (Array.isArray(g.steps)) {
              for (const sp of g.steps) {
                if (sp && sp.targetSessionId) goalLinkedSessionIds.add(String(sp.targetSessionId))
                if (sp && sp.boundTaskId) goalBoundTaskIds.add(String(sp.boundTaskId))
              }
            }
          }
          const visibleDshTasks = (st.serverState && Array.isArray(st.serverState.dshTasks) ? st.serverState.dshTasks : []).filter((t) => {
            if (!t) return false
            if (t.status === 'cancelled') return false
            if (t.taskId && goalBoundTaskIds.has(String(t.taskId))) return false
            if (t.sessionId && goalLinkedSessionIds.has(String(t.sessionId))) return false
            if (/^\[ReAct\s+\d+\/\d+\]/i.test(String(t.title || '').trim())) return false
            return true
          })
          const visibleTaskSessionIds = new Set(visibleDshTasks.map((t) => t.sessionId).filter(Boolean))
          const rawRibbonItems = [
            ...reactGoals
              .filter((g) => g && g.status !== 'cancelled')
              .slice(0, 8)
              .map((g) => {
                const steps = Array.isArray(g.steps) ? g.steps : []
                const doneCnt = steps.filter((sp) => sp && sp.status === 'completed').length
                const pct = steps.length > 0 ? Math.round((doneCnt / steps.length) * 100) : g.status === 'completed' ? 100 : 18
                const isDone = g.status === 'completed' || g.status === 'failed'
                return {
                  id: `goal:${g.goalId}`,
                  kind: 'goal',
                  goalId: g.goalId,
                  goal: g,
                  title: g.title || '自主任务',
                  sessionId:
                    g.activeWorkerSessionId ||
                    (Array.isArray(g.linkedSessions) && g.linkedSessions[0] ? g.linkedSessions[0] : null),
                  status: g.status || 'running',
                  statusLabel:
                    g.status === 'completed'
                      ? '已完成'
                      : g.status === 'failed'
                        ? '异常'
                        : g.status === 'needs-human'
                          ? '待确认'
                          : `${doneCnt}/${steps.length || 1} 步`,
                  progressPct: pct,
                  detail: g.objective || '',
                  warn: g.status === 'failed' || g.status === 'needs-human',
                  done: isDone,
                }
              }),
            ...visibleDshTasks.map((t) => ({
              id: `task:${t.taskId}`,
              kind: 'task',
              goalId: null,
              title: t.title,
              sessionId: t.sessionId,
              status: t.status,
              statusLabel: t.status === 'completed' ? '已完成' : t.status === 'error' ? '异常' : '执行中',
              progressPct: t.status === 'completed' ? 100 : t.status === 'error' ? 100 : 52,
              detail: t.lastActivity || t.summary || '',
              warn: t.status === 'error',
              done: t.status === 'completed' || t.status === 'error',
            })),
            ...st.sessions
              .filter((s) => {
                if (!s || !s.sessionId) return false
                if (goalLinkedSessionIds.has(String(s.sessionId))) return false
                if (visibleTaskSessionIds.has(String(s.sessionId))) return false
                const ttl = String(s.title || '').trim()
                if (/^\[Amadeus\]\s*\[ReAct/i.test(ttl) || /^\[ReAct\s+\d+\/\d+\]/i.test(ttl)) return false
                return true
              })
              .slice(0, 10)
              .map((s) => ({
                id: `sess:${s.sessionId}`,
                kind: 'session',
                goalId: null,
                title: s.title || s.sessionId.slice(0, 12),
                sessionId: s.sessionId,
                status: s.running ? 'running' : 'idle',
                statusLabel: s.running ? '运行中' : '会话',
                progressPct: s.running ? 60 : 100,
                detail: s.cwd || '',
                warn: false,
                done: !s.running,
              })),
          ]
          /* #1: "A healthy state takes no space" — hide completed/cancelled tasks once read & dismissed. */
          const allRibbonItems = rawRibbonItems.filter((item) => !isTaskRead(item))
          const hasFinishedRibbonItems =
            allRibbonItems.some((item) => item.done) ||
            reactGoals.some((g) => g && (g.status === 'completed' || g.status === 'cancelled' || g.status === 'failed'))
          const visibleRibbonLimit = form === 'studio' ? 9 : 4
          const ribbonVisible = allRibbonItems.slice(0, visibleRibbonLimit)
          const ribbonOverflow = allRibbonItems.slice(visibleRibbonLimit)

          const dismissRibbonItem = (item, ev) => {
            if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation()
            if (!item) return
            const readAt = new Date().toISOString()
            const idsToMark = [item.id]
            if (item.goalId) idsToMark.push(`goal:${item.goalId}`)
            if (item.sessionId) idsToMark.push(`sess:${item.sessionId}`)
            store.setState((s) => {
              const nextMap = { ...(s.readTaskIds || {}) }
              for (const k of idsToMark) nextMap[k] = readAt
              return { ...s, readTaskIds: nextMap }
            })
            if ((item.goalId && inspectedGoalId === item.goalId) || (item.sessionId && st.inspectedSessionId === item.sessionId)) {
              setTimelineDrawerOpen(false)
              setInspectedGoalId(null)
            }
            if (!item.done && item.kind === 'goal' && item.goalId) {
              /* 015-2: Active goal close button invokes direct mechanical cancel with 0 new sessions. */
              void fetch('/amadeus-studio/api/control/cancel-goal-and-sessions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ goalId: item.goalId, reason: 'user-ribbon-close' }),
              })
                .then(() => refreshAllState())
                .catch(() => {})
              return
            }
            void fetch('/amadeus-studio/api/tasks/dismiss', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ taskKey: item.id, goalId: item.goalId || undefined, status: item.status || 'completed' }),
            })
              .then(() => refreshAllState())
              .catch(() => {})
          }

          const clearFinishedTasks = () => {
            setTimelineDrawerOpen(false)
            setInspectedGoalId(null)
            void fetch('/amadeus-studio/api/tasks/clear-finished', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({}),
            })
              .then(() => refreshAllState())
              .catch(() => {})
          }

          const markTaskReadAndDismiss = (item) => {
            if (!item || !item.done) {
              setTimelineDrawerOpen(false)
              return
            }
            const readAt = new Date().toISOString()
            const idsToMark = [item.id]
            if (item.goalId) idsToMark.push(`goal:${item.goalId}`)
            if (item.kind === 'session' && item.sessionId) idsToMark.push(`sess:${item.sessionId}`)
            store.setState((s) => {
              const nextMap = { ...(s.readTaskIds || {}) }
              for (const k of idsToMark) nextMap[k] = readAt
              return { ...s, readTaskIds: nextMap }
            })
            setTimelineDrawerOpen(false)
            setInspectedGoalId(null)
            for (const k of idsToMark) {
              void fetch('/amadeus-studio/api/tasks/mark-read', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ taskKey: k, status: item.status || 'completed' }),
              }).catch(() => {})
            }
          }

          const inspectedGoal =
            inspectedGoalId ? reactGoals.find((g) => g.goalId === inspectedGoalId) || null : null
          const activeInspectedItem =
            (inspectedGoalId ? rawRibbonItems.find((x) => x.goalId === inspectedGoalId) : null) ||
            (st.inspectedSessionId ? rawRibbonItems.find((x) => !x.goalId && x.sessionId === st.inspectedSessionId) : null) ||
            null
          const closeTimelineDrawer = () => {
            if (activeInspectedItem && activeInspectedItem.done) {
              markTaskReadAndDismiss(activeInspectedItem)
              return
            }
            setTimelineDrawerOpen(false)
          }
          const handleTaskCardClick = (item) => {
            if (!item) return
            if (item.kind === 'goal') {
              const same = timelineDrawerOpen && inspectedGoalId === item.goalId
              if (same) {
                if (item.done) markTaskReadAndDismiss(item)
                else setTimelineDrawerOpen(false)
                return
              }
              setInspectedGoalId(item.goalId)
              if (item.sessionId) void fetchTimelineForSession(item.sessionId)
              setTimelineDrawerOpen(true)
              return
            }
            const same = timelineDrawerOpen && !inspectedGoalId && st.inspectedSessionId === item.sessionId
            if (same) {
              if (item.done) markTaskReadAndDismiss(item)
              else setTimelineDrawerOpen(false)
              return
            }
            setInspectedGoalId(null)
            void fetchTimelineForSession(item.sessionId)
            setTimelineDrawerOpen(true)
          }

          const inspectedSid =
            st.inspectedSessionId ||
            st.activeSessionId ||
            (allRibbonItems[0] && allRibbonItems[0].sessionId) ||
            null
          const timelineTrees = readNativeTimelineTrees(inspectedSid)
          const permCatalog =
            st.permissionsCatalog ||
            (st.serverState && st.serverState.permissions) || {
              supported: false,
              amadeusPreset: 'workspace-write',
              options: [],
            }
          const permOptions =
            Array.isArray(permCatalog.options) && permCatalog.options.length > 0
              ? permCatalog.options
              : [
                  { value: 'read-only', name: '只读' },
                  { value: 'workspace-write', name: '工作区写入' },
                  { value: 'danger-full-access', name: '完全访问' },
                ]
          const permLabelMap = {
            'read-only': '只读',
            'workspace-write': '工作区写入',
            auto: '自动',
            'danger-full-access': '完全访问',
            custom: '自定义',
          }
          const winningSourceLabel = {
            session: '按老会话档位',
            amadeus: '按 Amadeus 档位',
            intersection: '按双方较严交集',
            'new-session': '按新会话档位',
          }
          const voiceLabels = {
            idle: '在场',
            listen: '聆听中',
            speak: '说话中',
            overlap: '附和 · 重叠流',
            yield: '已让出',
          }
          const isSpeakingNow = st.voiceState === 'speak' || st.voiceState === 'overlap'
          const permLabel = readNativePermissionLabel()
          const wsFrameRev =
            (st.serverState && st.serverState.workspaceProjection && st.serverState.workspaceProjection.frameRevision) || 0
          const deliveryStats =
            (st.serverState && st.serverState.sharedWorkspace && st.serverState.sharedWorkspace.deliveryStats) || null
          const topoActive =
            st.topologyRuntime && Array.isArray(st.topologyRuntime.mounted) && st.topologyRuntime.mounted[0]
              ? st.topologyRuntime.mounted[0]
              : null

          const rootClass =
            form === 'sidebar'
              ? 'ama-root f-sidebar'
              : form === 'ambient-open'
                ? 'ama-root f-ambient-open'
                : 'ama-root f-studio'

          return h(
            'div',
            { className: rootClass, id: 'ama' },
            /* Top Header Bar (#amaTop) */
            h(
              'header',
              { id: 'amaTop', className: 'ama-top' },
              h('div', { className: 'ama-wm' }, h('b', null, 'Amadeus'), h('span', null, '随身秘书')),
              h(
                'span',
                { id: 'st', className: `ama-st ${st.voiceState}` },
                h('i', null),
                h('span', { id: 'stx' }, voiceLabels[st.voiceState] || '在场'),
              ),
              h(
                'span',
                { id: 'avSlot', className: 'ama-avslot' },
                st.voiceCallActive
                  ? h(
                      'span',
                      { className: 'ama-avp' },
                      h(Icon, { name: 'video', size: 13 }),
                      '语音通道',
                      h(
                        'button',
                        { type: 'button', title: '关闭语音并排干', onClick: () => stopContinuousMic() },
                        h(Icon, { name: 'x', size: 12 }),
                      ),
                    )
                  : null,
                st.videoCallActive
                  ? h(
                      'span',
                      { className: 'ama-avp' },
                      h(Icon, { name: 'video', size: 13 }),
                      '视频通话中',
                      h(
                        'button',
                        { type: 'button', title: '关闭视频通话并排干', onClick: () => void toggleVideoCall() },
                        h(Icon, { name: 'x', size: 12 }),
                      ),
                    )
                  : null,
                st.screenObserving
                  ? h(
                      'span',
                      { className: 'ama-avp' },
                      h(Icon, { name: 'screen', size: 13 }),
                      '屏幕观察',
                      h(
                        'button',
                        { type: 'button', title: '停止屏幕观察并排干', onClick: () => void toggleScreenObserve() },
                        h(Icon, { name: 'x', size: 12 }),
                      ),
                    )
                  : null,
              ),
              h('span', { className: 'ama-sp' }),
              h(
                'span',
                { className: 'ama-cap' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: `ama-ib${st.dnd ? ' on' : ''}`,
                    title: '免打扰',
                    onClick: () => void toggleDnd(),
                  },
                  h(Icon, { name: st.dnd ? 'bellOff' : 'bell' }),
                ),
                  h(
                    'button',
                    {
                      id: 'bEye',
                      type: 'button',
                      className: `ama-ib${st.screenObserving ? ' on' : ''}`,
                      title: '屏幕观察开关（右键可选择窗口或自定义区域）',
                      onClick: () => void toggleScreenObserve(),
                      onContextMenu: (e) => {
                        e.preventDefault()
                        const nextOpen = !store.getState().visionTargetMenuOpen
                        store.setState({ visionTargetMenuOpen: nextOpen })
                        if (nextOpen) void fetchVisionWindows()
                      },
                    },
                    h(Icon, { name: 'eye' }),
                  ),
                  st.visionTargetMenuOpen
                    ? h(
                        'div',
                        {
                          className: 'ama-vision-menu',
                          style: {
                            position: 'absolute',
                            top: '44px',
                            right: '96px',
                            zIndex: 60,
                            background: 'var(--bg-elevated, #181a1f)',
                            border: '1px solid var(--border, rgba(255,255,255,0.12))',
                            borderRadius: '10px',
                            padding: '8px',
                            minWidth: '240px',
                            maxWidth: '300px',
                            boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
                            fontSize: '12px',
                          },
                        },
                        h('div', { style: { fontWeight: 600, marginBottom: '6px' } }, '视觉目标（全屏 / 窗口 / 区域）'),
                        h(
                          'div',
                          { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', marginBottom: '6px' } },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'ama-btn',
                              onClick: () => {
                                void applyVisionRegion({ source: 'screen', region: null })
                                store.setState({ visionTargetMenuOpen: false })
                              },
                            },
                            '全屏',
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'ama-btn',
                              onClick: () => {
                                void applyVisionRegion({ source: 'region', region: { x: 0, y: 0, width: 960, height: 640 } })
                                store.setState({ visionTargetMenuOpen: false })
                              },
                            },
                            '左上区域(960×640)',
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'ama-btn',
                              onClick: () => void fetchVisionWindows(),
                            },
                            '刷新窗口',
                          ),
                          st.activeVisionWindowNodeId
                            ? h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'ama-btn',
                                  onClick: () => void detachVisionWindow(st.activeVisionWindowNodeId),
                                },
                                '解绑窗口',
                              )
                            : null,
                        ),
                        ...(Array.isArray(st.visionWindowsList) ? st.visionWindowsList.slice(0, 8) : []).map((win) =>
                          h(
                            'button',
                            {
                              key: String(win.hwnd || win.title),
                              type: 'button',
                              style: {
                                display: 'block',
                                width: '100%',
                                textAlign: 'left',
                                padding: '4px 6px',
                                marginBottom: '2px',
                                background: 'transparent',
                                border: 'none',
                                color: 'inherit',
                                cursor: 'pointer',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              },
                              onClick: () => {
                                void attachVisionWindow(String(win.hwnd || ''), String(win.title || ''))
                                store.setState({ visionTargetMenuOpen: false })
                              },
                            },
                            String(win.title || win.hwnd || '窗口'),
                          ),
                        ),
                      )
                    : null,
                h(
                  'button',
                  {
                    id: 'bTts',
                    type: 'button',
                    className: `ama-ib${st.ttsEnabled !== false ? ' on' : ''}`,
                    title: st.ttsEnabled !== false ? '语音朗读已开启（点击全局静音）' : '语音朗读已静音（点击开启朗读）',
                    onClick: () => void toggleTtsEnabled(),
                  },
                  h(Icon, { name: st.ttsEnabled !== false ? 'volume' : 'volumeOff' }),
                ),
                h('span', { className: 'ama-sep' }),
                h(
                  'select',
                  {
                    id: 'permPresetSel',
                    className: 'ama-perm-select',
                    title: 'DSH 原生权限档位（复用老会话取双方较严交集，新建会话按新会话档位）',
                    value: permCatalog.amadeusPreset || 'workspace-write',
                    onChange: (e) => void switchAmadeusPermissionPreset(e.target.value),
                  },
                  ...permOptions.map((opt) =>
                    h(
                      'option',
                      { key: opt.value, value: opt.value },
                      permLabelMap[opt.value] || opt.name || opt.value,
                    ),
                  ),
                ),
                h(
                  'button',
                  {
                    id: 'bPet',
                    type: 'button',
                    className: `ama-ib${st.petOverlayOpen ? ' on' : ''}`,
                    title: '切换纯桌宠模式（优先拉起 Windows 独立透明置顶桌宠窗）',
                    onClick: () => void launchDeskPetMode(),
                  },
                  h(Icon, { name: 'expand', size: 15 }),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: `ama-ib${inspOpen ? ' on' : ''}`,
                    title: '展示面板（动态拓扑 / CUA 监控 / 完成报告）',
                    onClick: () => openDisplayView(inspView || 'topology', true),
                  },
                  h(Icon, { name: 'topo' }),
                ),
                form === 'ambient-open'
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'ama-ib',
                        title: '在全景工作台打开',
                        onClick: () => openAmadeusFullView(),
                      },
                      h(Icon, { name: 'expand', size: 15 }),
                    )
                  : null,
                onCollapse
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'ama-ib',
                        title: '收起为呼吸胶囊',
                        onClick: onCollapse,
                      },
                      h(Icon, { name: 'x', size: 15 }),
                    )
                  : null,
              ),
            ),

            /* Auto-layout Peripheral Ribbon (#ribbon): zero horizontal scrollbar + overflow popover + click-to-inspect timeline */
            h(
              'div',
              { id: 'ribbon', className: 'ama-ribbon' },
              st.workspaces.length > 0
                ? h(
                    'select',
                    {
                      value: st.selectedWorkspaceId,
                      onChange: (e) => {
                        const nextWs = e.target.value
                        store.setState({ selectedWorkspaceId: nextWs })
                        void fetch('/amadeus-studio/api/settings', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ defaultWorkspaceId: nextWs }),
                        }).catch(() => {})
                      },
                      style: {
                        fontSize: '0.86em',
                        color: 'var(--ama-ink2)',
                        background: 'var(--ama-soft)',
                        border: '1px solid var(--ama-line)',
                        borderRadius: '999px',
                        padding: '3px 10px',
                        outline: 'none',
                        flex: 'none',
                      },
                    },
                    h('option', { value: '' }, `工作区 (${st.workspaces.length})`),
                    ...st.workspaces.map((w) => h('option', { key: w.id, value: w.id }, w.title)),
                  )
                : null,
              h(
                'div',
                { className: 'ama-ribbon-track' },
                ...ribbonVisible.map((item) => {
                  const isActiveCard =
                    timelineDrawerOpen &&
                    ((item.kind === 'goal' && inspectedGoalId === item.goalId) ||
                      (item.kind !== 'goal' && !inspectedGoalId && inspectedSid === item.sessionId))
                  return h(
                    'div',
                    {
                      key: item.id,
                      role: 'button',
                      tabIndex: 0,
                      className: `ama-task-card${isActiveCard ? ' active' : ''}${item.warn ? ' warn' : item.done ? ' done' : ''}`,
                      title: `${item.title}${item.detail ? ' · ' + item.detail : ''}（单击右侧展开时间线，再点收起${item.sessionId ? '；双击跳转原生会话' : ''}）`,
                      onClick: () => handleTaskCardClick(item),
                      onKeyDown: (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          handleTaskCardClick(item)
                        }
                      },
                      onDoubleClick: () => {
                        if (item.done) markTaskReadAndDismiss(item)
                        if (item.sessionId) openDshSession(item.sessionId)
                      },
                    },
                    h(
                      'div',
                      { className: 'ama-task-hd' },
                      h('i', { className: 'ama-task-dot' }),
                      h('span', { className: 'ama-task-title' }, item.title),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'ama-task-close',
                          title: item.done ? '清除此任务卡片' : '机械终止此任务并关闭',
                          onClick: (ev) => dismissRibbonItem(item, ev),
                        },
                        h(Icon, { name: 'x', size: 12 }),
                      ),
                    ),
                    h(
                      'div',
                      { className: 'ama-task-meta' },
                      h(
                        'span',
                        { className: 'ama-task-prog' },
                        h('i', { style: { width: `${Math.max(8, Math.min(100, item.progressPct || 0))}%` } }),
                      ),
                      h('span', { className: 'ama-num' }, item.statusLabel || item.status),
                    ),
                  )
                }),
              ),
              hasFinishedRibbonItems
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'ama-ribbon-overflow',
                      title: '一键清空所有已完成/已终止的任务卡片（持久化不复活）',
                      onClick: () => clearFinishedTasks(),
                    },
                    '清空已结束',
                  )
                : null,
              ribbonOverflow.length > 0
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'ama-ribbon-overflow',
                      title: '展开更多后台任务与会话',
                      onClick: () => setOverflowOpen((v) => !v),
                    },
                    `+${ribbonOverflow.length}`,
                  )
                : null,
              overflowOpen && ribbonOverflow.length > 0
                ? h(
                    'div',
                    { className: 'ama-overflow-pop' },
                    ...ribbonOverflow.map((item) =>
                      h(
                        'div',
                        { key: item.id, className: 'ama-overflow-row' },
                        h(
                          'button',
                          {
                            type: 'button',
                            style: { flex: 1, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                            onClick: () => {
                              setOverflowOpen(false)
                              handleTaskCardClick(item)
                            },
                          },
                          `${item.title} · ${item.statusLabel || item.status}`,
                        ),
                        item.sessionId
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'ama-tl-badge',
                                onClick: () => {
                                  setOverflowOpen(false)
                                  openDshSession(item.sessionId)
                                },
                              },
                              '打开会话',
                            )
                          : null,
                      ),
                    ),
                  )
                : null,
            ),

            /* Presence Stage (#stage): Atmospheric Radial Depth Glow (#halo) + Real Live2D Mount (#fig) + Dual Waveform (#wave) */
            h(
              'section',
              { id: 'stage', className: `ama-stage${isSpeakingNow ? ' speaking' : ''}` },
              h('div', { id: 'halo', className: 'ama-glow-bg', 'aria-hidden': true }),
              h(
                'div',
                { id: 'fig', className: 'ama-fig', ref: stageHostRef },
                !l2dFile
                  ? h(
                      'div',
                      { style: { fontSize: '12.5px', color: 'var(--ama-ink4)', textAlign: 'center' } },
                      'Amadeus Live2D 舞台就绪',
                    )
                  : null,
              ),
              h(
                'svg',
                { id: 'wave', className: 'ama-wave', viewBox: '0 0 300 46', 'aria-hidden': true },
                h('path', { className: 'wu', d: buildWavePath(st.rmsUser, 0.4, 16) }),
                h('path', { className: 'wa', d: buildWavePath(st.rmsAi, 2.1, 30) }),
              ),
            ),

            /* Living Briefing Desk (#desk): Clean Empty State ("我在。") + Persistent Conversation Drawer (Timeline collapsed into right drawer by default) */
            h(
              'section',
              { id: 'desk', className: 'ama-desk' },
              st.history.length === 0
                ? h(
                    'div',
                    { className: 'ama-empty' },
                    h('h2', null, '我在。'),
                    h(
                      'p',
                      null,
                      st.workspaces.length > 0
                        ? `已联动 ${st.workspaces.length} 个 DeepSeek Harness 工作区，单击上方任务卡片可展开右侧时间线。`
                        : '随时开口说话或键入你的安排，我会帮你同步跟进跨会话工作。',
                    ),
                  )
                : h(
                    'div',
                    { className: 'ama-conv-drawer' },
                    h(
                      'div',
                      { className: 'ama-conv-hd' },
                      h('span', null, `对话记录（${st.history.length}）`),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'ama-tl-badge',
                          onClick: () => setConvOpen((v) => !v),
                        },
                        convOpen ? '收起' : '展开',
                      ),
                    ),
                    convOpen
                      ? h(
                          'div',
                          { className: 'ama-conv-list' },
                          ...st.history.slice(-60).map((entry, idx) =>
                            h(
                              'div',
                              { key: entry.entryId || `hist-${idx}`, className: 'ama-conv-row' },
                              h('span', { className: 'ama-conv-role' }, entry.role === 'user' ? '你' : 'Amadeus'),
                              h(
                                'div',
                                { style: { minWidth: 0, wordBreak: 'break-word' } },
                                entry.role === 'assistant'
                                  ? renderSafeMarkdown(entry.interrupted && entry.playedPrefix ? entry.playedPrefix : entry.content)
                                  : (entry.interrupted && entry.playedPrefix ? entry.playedPrefix : entry.content),
                                entry.interrupted
                                  ? h('span', { style: { color: 'var(--ama-coral)', marginLeft: '6px', fontSize: '11px' } }, '已打断')
                                  : null,
                                h(
                                  'span',
                                  { className: 'ama-conv-acts' },
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      title: '引用此消息到输入框',
                                      onClick: () =>
                                        insertTextIntoInput(
                                          formatQuotedMessage(
                                            entry.role,
                                            entry.interrupted && entry.playedPrefix ? entry.playedPrefix : entry.content,
                                          ),
                                        ),
                                    },
                                    h(Icon, { name: 'quote', size: 11 }),
                                    '引用',
                                  ),
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      title: '跳转会话轨迹时间线',
                                      onClick: () => {
                                        const targetSid =
                                          entry.sessionId ||
                                          st.inspectedSessionId ||
                                          st.activeSessionId ||
                                          (st.serverState && st.serverState.nativeRouter && st.serverState.nativeRouter.sessionId) ||
                                          null
                                        if (targetSid) {
                                          store.setState({ inspectedSessionId: targetSid })
                                          void refreshTimeline(targetSid)
                                        }
                                        setTimelineDrawerOpen(true)
                                      },
                                    },
                                    h(Icon, { name: 'clock', size: 11 }),
                                    '轨迹',
                                  ),
                                ),
                              ),
                            ),
                          ),
                        )
                      : null,
                  ),
            ),

            /* Footer Dock (#sub): Fixed Above-Chat Approval Bar (#cards / #approvalBar) + Dual-Track Subtitles + Input Bar */
            h(
              'footer',
              { id: 'sub', className: 'ama-sub' },
              h(
                'div',
                { id: 'cards' },
                st.serverState && st.serverState.persistenceHealth && st.serverState.persistenceHealth.anyCorruptLocked
                  ? (() => {
                      const ph = st.serverState.persistenceHealth
                      const backups = [
                        ph.durableExecution && ph.durableExecution.corruptLocked
                          ? `durable: ${ph.durableExecution.corruptBackupPath || '已备份'}`
                          : null,
                        ph.sessionBindings && ph.sessionBindings.corruptLocked
                          ? `bindings: ${ph.sessionBindings.corruptBackupPath || '已备份'}`
                          : null,
                      ].filter(Boolean)
                      return h(
                        'div',
                        { id: 'persistenceRecoverBar', className: 'ama-approval-bar', role: 'alert' },
                        h(
                          'div',
                          { className: 'ama-approval-hd' },
                          h(Icon, { name: 'alert', size: 14 }),
                          h('strong', { style: { color: 'var(--ama-ink)' } }, '持久化快照损坏保护已启用（无可用 .bak）'),
                          h('span', { className: 'ama-approval-pill' }, '已暂停覆盖写'),
                        ),
                        h(
                          'div',
                          { className: 'ama-approval-title' },
                          `原始损坏文件已完整保留（${backups.join('；')}）。确认备份无误后点击下方按钮立即解锁恢复落盘。`,
                        ),
                        h(
                          'div',
                          { className: 'ama-approval-acts' },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'ama-btn pri',
                              onClick: async () => {
                                try {
                                  await fetch('/amadeus-studio/api/persistence/recover', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ store: 'all' }),
                                  })
                                  void refreshAllState()
                                } catch {}
                              },
                            },
                            h(Icon, { name: 'check', size: 14 }),
                            '确认备份并解锁恢复落盘',
                          ),
                        ),
                      )
                    })()
                  : null,
                activeApproval
                  ? (() => {
                    const isNative = activeApproval.kind === 'native'
                    const raw = activeApproval.raw
                    const titleText = isNative
                      ? `${raw.toolName} · ${raw.reason}`
                      : raw.title || raw.toolName || '待确认操作'
                    const sessLabel = isNative ? raw.sessionTitle || raw.sessionId : raw.sessionId || '后台会话'
                    const tierLabel = isNative
                      ? `${permLabelMap[raw.effectivePreset] || raw.effectivePreset} · ${winningSourceLabel[raw.winningSource] || raw.winningSource}`
                      : '受控检查点'
                    return h(
                      'div',
                      { id: 'approvalBar', className: 'ama-approval-bar' },
                      h(
                        'div',
                        { className: 'ama-approval-hd' },
                        h(Icon, { name: 'shield', size: 14 }),
                        h('strong', { style: { color: 'var(--ama-ink)' } }, sessLabel),
                        h('span', { className: 'ama-approval-pill' }, tierLabel),
                        unifiedApprovals.length > 1
                          ? h(
                              'span',
                              { className: 'ama-approval-pill ama-num' },
                              `${Math.min(approvalIdx, unifiedApprovals.length - 1) + 1} / ${unifiedApprovals.length}`,
                            )
                          : null,
                        h('span', { className: 'ama-sp' }),
                        unifiedApprovals.length > 1
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'ama-tl-badge',
                                onClick: () => setApprovalIdx((i) => (i + 1) % unifiedApprovals.length),
                              },
                              '下一条',
                            )
                          : null,
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'ama-tl-badge',
                            onClick: () => setApprovalCollapsed((v) => !v),
                          },
                          approvalCollapsed ? '展开审批' : '折叠',
                        ),
                      ),
                      !approvalCollapsed
                        ? h(
                            React.Fragment,
                            null,
                            h('div', { className: 'ama-approval-title' }, titleText),
                            h(
                              'details',
                              { className: 'ama-tl-details' },
                              h('summary', null, '查看参数与风险说明（默认折叠）'),
                              h(
                                'pre',
                                null,
                                isNative
                                  ? `工具: ${raw.toolName}\n沙箱: ${raw.effectiveSandbox} | 审批策略: ${raw.effectiveApproval}\n说明: ${raw.reason}${raw.argsPreview ? '\n参数摘要: ' + raw.argsPreview : ''}`
                                  : String(raw.summary || '高风险操作等待确认'),
                              ),
                            ),
                            h(
                              'div',
                              { className: 'ama-approval-iso' },
                              isNative
                                ? raw.privacyNote
                                : '仅展示获准投影摘要；secret: true 凭据永不跨边或落日志',
                            ),
                            modifyOpen
                              ? h('input', {
                                  type: 'text',
                                  value: steerDraft,
                                  onChange: (e) => setSteerDraft(e.target.value),
                                  placeholder: '输入修改参数或纠偏说明，提交后回传目标会话...',
                                  style: {
                                    width: '100%',
                                    marginTop: '8px',
                                    padding: '6px 9px',
                                    borderRadius: '7px',
                                    border: '1px solid var(--ama-line)',
                                    background: 'var(--ama-paper)',
                                    color: 'var(--ama-ink)',
                                    fontSize: '12px',
                                  },
                                })
                              : null,
                            h(
                              'div',
                              { className: 'ama-approval-acts' },
                              h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'ama-btn pri',
                                  onClick: () => {
                                    setModifyOpen(false)
                                    if (isNative) void resolveNativeApproval(raw, 'approve')
                                    else void resolveCheckpointCard(raw, 'approve')
                                  },
                                },
                                h(Icon, { name: 'check', size: 14 }),
                                '允许',
                              ),
                              h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'ama-btn gh',
                                  onClick: () => {
                                    if (!modifyOpen) {
                                      setModifyOpen(true)
                                      return
                                    }
                                    const note = steerDraft.trim()
                                    const prom = isNative ? resolveNativeApproval(raw, 'modify', note) : resolveCheckpointCard(raw, 'steer', note)
                                    void Promise.resolve(prom).then((r) => {
                                      if (r && r.ok) {
                                        clearPersistedDraftFieldIfMatch(form, 'steerDraft', note)
                                        writePersistedDraftPatch(form, { modifyOpen: false })
                                        setSteerDraftRaw((cur) => (cur.trim() === note ? '' : cur))
                                        setModifyOpenRaw(false)
                                      }
                                    })
                                  },
                                },
                                modifyOpen ? '提交修改参数' : '修改参数',
                              ),
                              h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'ama-btn dn',
                                  onClick: () => {
                                    setModifyOpen(false)
                                    if (isNative) void resolveNativeApproval(raw, 'deny')
                                    else void resolveCheckpointCard(raw, 'cancel')
                                  },
                                },
                                '拒绝',
                              ),
                              raw.sessionId
                                ? h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'ama-btn gh',
                                      onClick: () => openDshSession(raw.sessionId),
                                    },
                                    '打开会话',
                                  )
                                : null,
                            ),
                          )
                        : null,
                    )
                  })()
                : null,
                activeQuestion
                  ? (() => {
                    const qItems = Array.isArray(activeQuestion.questions) ? activeQuestion.questions : []
                    const qSessLabel = activeQuestion.sessionTitle || activeQuestion.sessionId || '工作会话'
                    const getDraft = (itemId) => {
                      const key = `${activeQuestion.questionId}:${itemId}`
                      return questionDrafts[key] || { selected: [], custom: '' }
                    }
                    const toggleOption = (item, label) => {
                      const key = `${activeQuestion.questionId}:${item.id}`
                      setQuestionDrafts((prev) => {
                        const cur = prev[key] || { selected: [], custom: '' }
                        const exists = cur.selected.includes(label)
                        const nextSel = item.multiSelect
                          ? (exists ? cur.selected.filter((x) => x !== label) : [...cur.selected, label])
                          : (exists ? [] : [label])
                        return { ...prev, [key]: { ...cur, selected: nextSel } }
                      })
                    }
                    const setCustomText = (item, textVal) => {
                      const key = `${activeQuestion.questionId}:${item.id}`
                      setQuestionDrafts((prev) => {
                        const cur = prev[key] || { selected: [], custom: '' }
                        return { ...prev, [key]: { ...cur, custom: textVal } }
                      })
                    }
                    const submitQuestionNow = () => {
                      const answers = qItems.map((item) => {
                        const d = getDraft(item.id)
                        const custom = String(d.custom || '').trim()
                        const selected = Array.isArray(d.selected) && d.selected.length > 0
                          ? d.selected
                          : (!custom && Array.isArray(item.options) && item.options[0] ? [item.options[0].label] : [])
                        return {
                          id: item.id,
                          selected,
                          ...(custom ? { custom } : {}),
                        }
                      })
                      void Promise.resolve(submitMirrorQuestionAnswer(activeQuestion, answers)).then((r) => {
                        if (r && r.ok) {
                          const qPrefix = `${activeQuestion.questionId}:`
                          const curPersisted = readPersistedDraft(form).questionDrafts || {}
                          const nextPersisted = {}
                          for (const [k, v] of Object.entries(curPersisted)) {
                            if (!k.startsWith(qPrefix)) nextPersisted[k] = v
                          }
                          writePersistedDraftPatch(form, { questionDrafts: nextPersisted })
                          setQuestionDraftsRaw((prev) => {
                            const next = {}
                            for (const [k, v] of Object.entries(prev || {})) {
                              if (!k.startsWith(qPrefix)) next[k] = v
                            }
                            return next
                          })
                        }
                      })
                    }
                    return h(
                      'div',
                      { id: 'questionBar', className: 'ama-qcard' },
                      h(
                        'div',
                        { className: 'ama-approval-hd' },
                        h(Icon, { name: 'message', size: 14 }),
                        h('strong', { style: { color: 'var(--ama-ink)' } }, qSessLabel),
                        h('span', { className: 'ama-approval-pill' }, '原生提问镜像 · 双端同步'),
                        openQuestions.length > 1
                          ? h(
                              'span',
                              { className: 'ama-approval-pill ama-num' },
                              `${Math.min(questionIdx, openQuestions.length - 1) + 1} / ${openQuestions.length}`,
                            )
                          : null,
                        h('span', { className: 'ama-sp' }),
                        openQuestions.length > 1
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'ama-tl-badge',
                                onClick: () => setQuestionIdx((i) => (i + 1) % openQuestions.length),
                              },
                              '下一题',
                            )
                          : null,
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'ama-tl-badge',
                            onClick: () => setQuestionCollapsed((v) => !v),
                          },
                          questionCollapsed ? '展开提问' : '折叠',
                        ),
                      ),
                      !questionCollapsed
                        ? h(
                            React.Fragment,
                            null,
                            ...qItems.map((item, idx) => {
                              const draft = getDraft(item.id)
                              const opts = Array.isArray(item.options) ? item.options : []
                              return h(
                                'div',
                                { key: item.id || `q-${idx}`, className: 'ama-q-item' },
                                item.header
                                  ? h('span', { className: 'ama-approval-pill', style: { marginBottom: '4px' } }, item.header)
                                  : null,
                                h('div', { className: 'ama-approval-title' }, item.question || '请选择'),
                                item.detail
                                  ? h('div', { style: { fontSize: '12px', color: 'var(--ama-ink3)', marginBottom: '4px' } }, item.detail)
                                  : null,
                                opts.length > 0
                                  ? h(
                                      'div',
                                      { className: 'ama-q-opts' },
                                      ...opts.map((opt, oi) => {
                                        const isSel = draft.selected.includes(opt.label)
                                        return h(
                                          'button',
                                          {
                                            key: `${item.id}-opt-${oi}`,
                                            type: 'button',
                                            className: `ama-q-opt${isSel ? ' sel' : ''}`,
                                            onClick: () => toggleOption(item, opt.label),
                                          },
                                          h('span', null, opt.label),
                                          opt.description ? h('small', null, opt.description) : null,
                                        )
                                      }),
                                    )
                                  : null,
                                h('input', {
                                  type: 'text',
                                  value: draft.custom,
                                  onChange: (e) => setCustomText(item, e.target.value),
                                  placeholder: opts.length > 0 ? '或输入自定义补充答案（可选）...' : '输入回答内容...',
                                  style: {
                                    width: '100%',
                                    marginTop: '6px',
                                    padding: '5px 8px',
                                    borderRadius: '7px',
                                    border: '1px solid var(--ama-line)',
                                    background: 'var(--ama-paper)',
                                    color: 'var(--ama-ink)',
                                    fontSize: '12px',
                                  },
                                }),
                              )
                            }),
                            h(
                              'div',
                              { className: 'ama-approval-acts' },
                              h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'ama-btn pri',
                                  onClick: submitQuestionNow,
                                },
                                h(Icon, { name: 'check', size: 14 }),
                                '提交选择',
                              ),
                              activeQuestion.sessionId
                                ? h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'ama-btn gh',
                                      onClick: () => openDshSession(activeQuestion.sessionId),
                                    },
                                    '打开会话',
                                  )
                                : null,
                            ),
                          )
                        : null,
                    )
                  })()
                : null,
              ),
              h(
                'div',
                { id: 'tracks', className: 'ama-tracks' },
                h(
                  'div',
                  { className: 'ama-tr u' },
                  h('span', { className: 'w' }, '你'),
                  h(
                    'span',
                    { className: 'x' },
                    st.userTrack.committed || '',
                    st.userTrack.partial ? h('span', { className: 'gh' }, st.userTrack.partial) : null,
                  ),
                ),
                h(
                  'div',
                  { className: 'ama-tr a' },
                  h('span', { className: 'w' }, 'Amadeus'),
                  h(
                    'span',
                    { className: 'x' },
                    st.assistantTrack.text ? renderSafeMarkdown(st.assistantTrack.text) : '',
                    st.assistantTrack.cutMark
                      ? h('span', { className: 'cutmark' }, st.assistantTrack.cutMark)
                      : null,
                    st.assistantTrack.ghost
                      ? h('span', { className: 'ghost' }, st.assistantTrack.ghost)
                      : null,
                  ),
                ),
              ),
              h(
                'div',
                { className: 'ama-bar-wrap' },
                triggerMenu && triggerItems.length > 0
                  ? h(
                      'div',
                      { className: 'ama-trigger-pop', role: 'listbox', 'data-trigger-kind': triggerMenu.kind },
                      ...triggerItems.map((item, idx) =>
                        h(
                          'button',
                          {
                            key: item.id || `${item.kind}-${idx}`,
                            type: 'button',
                            className: `ama-trigger-item${idx === triggerIdx ? ' sel' : ''}`,
                            onMouseDown: (ev) => {
                              ev.preventDefault()
                              applyTriggerItem(item)
                            },
                          },
                          h('span', null, item.label),
                          h('span', { style: { fontSize: '0.8em', color: 'var(--ama-ink4)' } }, item.desc || ''),
                        ),
                      ),
                    )
                  : null,
                h(
                  'form',
                  {
                    className: `ama-bar${dragOver ? ' drag-over' : ''}`,
                    onDragOver: (e) => {
                      e.preventDefault()
                      if (!dragOver) setDragOver(true)
                    },
                    onDragLeave: () => setDragOver(false),
                    onDrop: (e) => {
                      e.preventDefault()
                      setDragOver(false)
                      const extracted = extractDropReferences(e.dataTransfer, getService('fileDrag'), st.sessions)
                      if (extracted.inserted.length > 0) {
                        insertTextIntoInput(extracted.inserted.join(' '))
                      }
                      for (const imgFile of extracted.imageFiles) {
                        submitVisionImageFile(imgFile)
                      }
                    },
                    onSubmit: (e) => {
                      e.preventDefault()
                      const v = inputText.trim()
                      if (!v) return
                      if (v.startsWith('/') && executeSlashCommand(v)) {
                        setTriggerMenu(null)
                        setTriggerItems([])
                        return
                      }
                      setTriggerMenu(null)
                      setTriggerItems([])
                      const submittedVal = v
                      const clearSubmittedInput = () => {
                        clearPersistedDraftFieldIfMatch(form, 'inputText', submittedVal)
                        setInputTextRaw((cur) => (cur.trim() === submittedVal ? '' : cur))
                      }
                      void Promise.resolve(arbitrateAndDispatchTurn(submittedVal, 'text', { onAccepted: clearSubmittedInput }))
                    },
                  },
                  h(Icon, { name: st.dnd ? 'micOff' : 'mic', size: 16 }),
                  h('input', {
                    ref: inputElRef,
                    type: 'text',
                    value: inputText,
                    onChange: (e) => {
                      const nextVal = e.target.value
                      setInputText(nextVal)
                      refreshTriggerMenuFor(nextVal, e.target.selectionStart)
                    },
                    onKeyDown: (e) => {
                      if (!triggerMenu || triggerItems.length === 0) return
                      if (e.key === 'ArrowDown') {
                        e.preventDefault()
                        setTriggerIdx((i) => (i + 1) % triggerItems.length)
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault()
                        setTriggerIdx((i) => (i - 1 + triggerItems.length) % triggerItems.length)
                      } else if (e.key === 'Enter' || e.key === 'Tab') {
                        e.preventDefault()
                        applyTriggerItem(triggerItems[triggerIdx] || triggerItems[0])
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        setTriggerMenu(null)
                        setTriggerItems([])
                      }
                    },
                    placeholder: '说点什么，支持拖入会话/文件、@ 引用或 / 命令...',
                    autoComplete: 'off',
                  }),
                  isSpeakingNow
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'ama-ib dn',
                          title: '立即打断并排干',
                          onClick: () => void triggerBargeInNow(),
                        },
                        h(Icon, { name: 'stop', size: 15 }),
                      )
                    : null,
                  h(
                    'button',
                    {
                      type: 'button',
                      className: `ama-ib${st.videoCallActive ? ' on' : ''}`,
                      title: st.videoCallActive ? '关闭持续视频通话并排干' : '开启持续视频通话（静音低帧缓存，不伪造对话）',
                      onClick: () => void toggleVideoCall(),
                    },
                    h(Icon, { name: 'video', size: 15 }),
                  ),
                  h(
                    'label',
                    {
                      className: 'ama-ib',
                      title: '选择本地图片识图（或直接 Ctrl+V 贴图）',
                      style: { cursor: 'pointer' },
                    },
                    h(Icon, { name: 'screen', size: 15 }),
                    h('input', {
                      type: 'file',
                      accept: 'image/*',
                      style: { display: 'none' },
                      onChange: (e) => {
                        const f = e.target && e.target.files && e.target.files[0]
                        if (f) submitVisionImageFile(f)
                        e.target.value = ''
                      },
                    }),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: `ama-ib${st.voiceCallActive ? ' dn' : ''}`,
                      title: st.voiceCallActive ? '关闭全双工语音通话' : '开启全双工语音通话',
                      onClick: () => (st.voiceCallActive ? stopContinuousMic() : void startContinuousMic()),
                    },
                    h(Icon, { name: st.voiceCallActive ? 'phoneOff' : 'phone', size: 16 }),
                  ),
                  h(
                    'button',
                    { type: 'submit', className: 'ama-ib', title: '发送' },
                    h(Icon, { name: 'send', size: 15 }),
                  ),
                ),
              ),
            ),

            /* M2-G3: Unified DSH Native Right-Sidebar Timeline Panel (reuses native DSH timeline projection & theme/font tokens) */
            timelineDrawerOpen
              ? h(
                  'aside',
                  {
                    id: 'tlDrawer',
                    className: 'ama-tl-drawer',
                    style: {
                      background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
                      borderLeft: '1px solid var(--dsw-alias-border-l2, rgba(15,23,42,.1))',
                      color: 'var(--dsw-alias-label-primary, #0f172a)',
                      fontSize: 'var(--dsh-font-size-base, 14px)',
                    },
                  },
                  h(AmadeusTimelinePanel, {
                    inspectedGoal,
                    activeInspectedItem,
                    inspectedSid,
                    timelineTrees,
                    onDismissGoal: (ev) => dismissRibbonItem(activeInspectedItem, ev),
                    onMarkRead: () => markTaskReadAndDismiss(activeInspectedItem),
                    onClose: () => closeTimelineDrawer(),
                  }),
                )
              : null,

            /* M2-G3: Collapsed-by-default Topology Network Status + Focus Viewport Panel (#insp, unified with DSH native right sidebar) */
            inspOpen
              ? h(
                  'aside',
                  {
                    id: 'insp',
                    className: 'ama-insp',
                    style: {
                      background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
                      borderLeft: '1px solid var(--dsw-alias-border-l2, rgba(15,23,42,.1))',
                      color: 'var(--dsw-alias-label-primary, #0f172a)',
                      fontSize: 'var(--dsh-font-size-base, 14px)',
                    },
                  },
                  h(AmadeusTopologyFocusPanel, {
                    initialView: inspView,
                    onInsertReference: insertTextIntoInput,
                    onOpenTimeline: (sid) => {
                      if (sid) {
                        store.setState({ inspectedSessionId: sid })
                        void refreshTimeline(sid)
                      }
                      setTimelineDrawerOpen(true)
                    },
                    onClose: () => setInspOpen(false),
                  }),
                )
              : null,
          )
        }

        function AmadeusTimelinePanel(props) {
          const st = useAmadeusStore()
          const inspectedSid = (props && props.inspectedSid) || st.inspectedSessionId || st.activeSessionId || null
          const inspectedGoal = (props && props.inspectedGoal) || null
          const activeInspectedItem = (props && props.activeInspectedItem) || null
          const timelineTrees = (props && props.timelineTrees) || readNativeTimelineTrees(inspectedSid)
          const onClose = props && props.onClose
          return h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                height: '100%',
                background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
                color: 'var(--dsw-alias-label-primary, #0f172a)',
                fontSize: 'var(--dsh-font-size-base, 14px)',
              },
            },
            h(
              'div',
              {
                className: 'ama-tl-drawer-hd',
                style: {
                  background: 'var(--dsw-alias-bg-layer-2, #f8fafc)',
                  borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(15,23,42,.08))',
                },
              },
              h(Icon, { name: 'clock', size: 15 }),
              h(
                'strong',
                { style: { fontSize: '0.95em', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                inspectedGoal ? inspectedGoal.title : 'Amadeus 时间线（DSH 原生投影）',
              ),
              inspectedGoal && activeInspectedItem && !activeInspectedItem.done && props.onDismissGoal
                ? h('button', { type: 'button', className: 'ama-btn dn', style: { padding: '3px 9px', fontSize: '0.82em' }, onClick: props.onDismissGoal }, '终止计划')
                : null,
              activeInspectedItem && activeInspectedItem.done && props.onMarkRead
                ? h('button', { type: 'button', className: 'ama-btn gh', style: { padding: '3px 9px', fontSize: '0.82em' }, onClick: props.onMarkRead }, '标为已读')
                : null,
              inspectedSid
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'ama-btn gh',
                      style: { padding: '3px 9px', fontSize: '0.82em' },
                      onClick: () => openDshSession(inspectedSid),
                    },
                    '打开会话',
                  )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'ama-ib',
                  title: '在 DSH 原生右侧栏打开完整时间线',
                  onClick: () => openDshTimelineForSession(inspectedSid),
                },
                h(Icon, { name: 'expand', size: 14 }),
              ),
              onClose
                ? h('button', { type: 'button', className: 'ama-ib', title: '收起', onClick: onClose }, h(Icon, { name: 'x', size: 15 }))
                : null,
            ),
            h(
              'div',
              { className: 'ama-tl-drawer-bd' },
              inspectedGoal
                ? h(
                    'div',
                    { className: 'ama-tl-list' },
                    h(
                      'div',
                      { className: 'ama-tl-item' },
                      h(
                        'div',
                        { className: 'ama-tl-row' },
                        h('strong', { style: { fontSize: '0.9em' } }, `自主计划 · ${inspectedGoal.reportingPreference || 'default'}`),
                        h('span', { className: 'ama-tl-badge ama-num' }, inspectedGoal.status),
                      ),
                      ...(Array.isArray(inspectedGoal.steps) ? inspectedGoal.steps : []).map((sp, sIdx) =>
                        h(
                          'div',
                          { key: sp.stepId || `sp-${sIdx}`, style: { paddingLeft: '8px', borderLeft: '2px solid var(--dsw-alias-border-l2, #e2e8f0)', display: 'flex', flexDirection: 'column', gap: '3px' } },
                          h('div', { className: 'ama-tl-row' }, h('span', null, `${sIdx + 1}. ${sp.title}`), h('span', { className: 'ama-tl-badge' }, sp.status)),
                          sp.resultSummary || sp.error
                            ? h('details', { className: 'ama-tl-details' }, h('summary', null, String(sp.resultSummary || sp.error).slice(0, 56)), h('pre', null, String(sp.resultSummary || sp.error)))
                            : null,
                        ),
                      ),
                    ),
                  )
                : null,
              timelineTrees.length > 0
                ? h(
                    'div',
                    { className: 'ama-tl-list' },
                    ...timelineTrees.map((tree, tIdx) => {
                      const tasks = Array.isArray(tree && tree.tasks) ? tree.tasks : []
                      const doneCount = tasks.filter((t) => t && t.status === 'done').length
                      return h(
                        'div',
                        { key: (tree && tree.id) || `tree-${tIdx}`, className: 'ama-tl-item' },
                        h('div', { className: 'ama-tl-row' }, h('strong', { style: { fontSize: '0.92em' } }, (tree && tree.title) || '会话时间线'), h('span', { className: 'ama-tl-badge ama-num' }, `${doneCount}/${tasks.length || 0} · ${(tree && tree.status) || 'active'}`)),
                        ...tasks.map((tk, kIdx) =>
                          h(
                            'div',
                            { key: (tk && tk.id) || `tk-${kIdx}`, style: { paddingLeft: '8px', borderLeft: '2px solid var(--dsw-alias-border-l2, #e2e8f0)', display: 'flex', flexDirection: 'column', gap: '3px' } },
                            h('div', { className: 'ama-tl-row' }, h('span', null, (tk && tk.title) || '子步骤'), h('span', { className: 'ama-tl-badge' }, `${tk && tk.priority ? tk.priority + ' · ' : ''}${(tk && tk.status) || 'pending'}`)),
                            tk && (tk.details || tk.note)
                              ? h('details', { className: 'ama-tl-details' }, h('summary', null, tk.note ? `展开详情：${String(tk.note).slice(0, 48)}` : '展开工具与步骤详情'), h('pre', null, String(tk.details || tk.note || '')))
                              : null,
                          ),
                        ),
                      )
                    }),
                  )
                : !inspectedGoal
                  ? h('div', { style: { fontSize: '0.88em', color: 'var(--dsw-alias-label-tertiary, #64748b)', padding: '12px 4px' } }, '该会话暂无细分时间线步骤，双击任务卡片可直接打开原生会话。')
                  : null,
            ),
          )
        }

        /* M2-G2 (§14.3): Unified DshSidebarRightAdapter hosting 3 ErrorBoundary-isolated views:
         * View 1: ComfyUI-Style Dynamic Topology Canvas + Focus Viewport + R-5 Stop
         * View 2: CUA Parallel Worker Live Viewport (Multi-Tab + Security-Monitor Auto-Carousel)
         * View 3: Structured Completion Reports (Filter, Provenance Links, Copy, Read/Archive) */
        function ComfyTopologyCanvasView(props) {
          const st = useAmadeusStore()
          const focusSnap = props.focusSnap
          const ctrlStatus = props.ctrlStatus
          const onSelectNode = props.onSelectNode
          const onSendNodeControl = props.onSendNodeControl
          const onStopTopology = props.onStopTopology
          const onRemoveWatch = props.onRemoveWatch
          const onOpenSession = props.onOpenSession

          const vm = st.displayViewModel || null
          const topoItems =
            vm && vm.topology && Array.isArray(vm.topology.items) && vm.topology.items.length > 0
              ? vm.topology.items
              : (st.serverState && Array.isArray(st.serverState.mountedTopologies) ? st.serverState.mountedTopologies : []).map((t) => ({
                  topologyId: t.topologyId,
                  title: t.label || t.topologyId,
                  revision: t.revision || 1,
                  status: t.status || 'active',
                  runMode: t.runMode || 'continuous',
                  runsCount: t.runsCount || 0,
                  nodes: Array.isArray(t.nodes) ? t.nodes : [],
                  edges: (Array.isArray(t.edges) ? t.edges : []).map((e, idx) => {
                    const fParts = String(e.from || '').split('.')
                    const tParts = String(e.to || '').split('.')
                    return {
                      edgeId: `${t.topologyId}:e:${idx}`,
                      fromNodeId: fParts[0] || '',
                      fromPort: fParts[1] || 'output',
                      toNodeId: tParts[0] || '',
                      toPort: tParts[1] || 'input',
                      edgeKind:
                        e.edgeKind ||
                        (e.relation === 'data'
                          ? 'typed-edge'
                          : e.relation === 'media'
                            ? 'media-edge'
                            : e.relation === 'control'
                              ? 'gw-control'
                              : e.relation === 'session'
                                ? 'session-edge'
                                : e.relation === 'external'
                                  ? 'external-channel'
                                  : e.relation === 'expression'
                                    ? 'expression-exit'
                                    : 'gw-ingress'),
                      deliveryMode: e.deliveryMode || null,
                      handoffCount: e.handoffCount || 0,
                      isPulsing: Boolean(e.isPulsing),
                      telemetryState: e.telemetryState || (e.lastReceiptState ? 'active' : 'unknown'),
                      lastReceiptState: e.lastReceiptState || null,
                    }
                  }),
                  compileRejections: [],
                }))

          const [activeTopoId, setActiveTopoId] = React.useState(null)
          const selectedTopo =
            topoItems.find((t) => t.topologyId === activeTopoId) ||
            (vm && vm.topology && vm.topology.selectedTopologyId && topoItems.find((t) => t.topologyId === vm.topology.selectedTopologyId)) ||
            topoItems[0] ||
            null

          const sw = (st.serverState && st.serverState.sharedWorkspace) || null
          const wsFrameRev = sw && typeof sw.frameRevision === 'number' ? sw.frameRevision : 0
          const deliveryStats = (sw && sw.deliveryStats) || null
          const focusNodes = focusSnap && Array.isArray(focusSnap.nodes) ? focusSnap.nodes : []
          const focusNodeId =
            (vm && vm.topology && vm.topology.selectedNodeId) ||
            (focusSnap && focusSnap.focusNodeId) ||
            (focusNodes[0] && focusNodes[0].nodeId) ||
            null
          const insp = (vm && vm.topology && vm.topology.selectedNodeInspect) || (focusSnap && focusSnap.inspection) || null
          const slicePreview = insp && insp.slice
            ? JSON.stringify(insp.slice, null, 2).slice(0, 600)
            : insp
              ? JSON.stringify(insp, null, 2).slice(0, 600)
              : '点击画布中任意节点查看轻量 inspect() 摘要'
          const activeWatches =
            st.serverState &&
            st.serverState.localCapabilities &&
            Array.isArray(st.serverState.localCapabilities.activeVisualWatches)
              ? st.serverState.localCapabilities.activeVisualWatches
              : []

          /* Compute deterministic 3-column ComfyUI layout: input-channel | processing | output-channel */
          const topoNodes = selectedTopo && Array.isArray(selectedTopo.nodes) ? selectedTopo.nodes : []
          const topoEdges = selectedTopo && Array.isArray(selectedTopo.edges) ? selectedTopo.edges : []
          const colBuckets = { 'input-channel': [], processing: [], 'output-channel': [] }
          for (const n of topoNodes) {
            const cat = colBuckets[n.category] ? n.category : 'processing'
            colBuckets[cat].push(n)
          }
          const colX = { 'input-channel': 16, processing: 196, 'output-channel': 376 }
          const nodeWidth = 152
          const nodeHeight = 76
          const rowGap = 92
          const nodeCoords = {}
          let maxRows = 1
          for (const cat of ['input-channel', 'processing', 'output-channel']) {
            const list = colBuckets[cat]
            if (list.length > maxRows) maxRows = list.length
            list.forEach((n, idx) => {
              nodeCoords[n.nodeId] = {
                x: colX[cat],
                y: 16 + idx * rowGap,
                node: n,
              }
            })
          }
          const canvasW = 550
          const canvasH = Math.max(210, 32 + maxRows * rowGap)

          return h(
            'div',
            { className: 'ama-insp-bd', 'data-amadeus-view': 'topology' },
            topoItems.length > 0
              ? h(
                  'div',
                  { style: { display: 'flex', flexWrap: 'wrap', gap: '5px', marginBottom: '8px', alignItems: 'center' } },
                  ...topoItems.map((t) =>
                    h(
                      'button',
                      {
                        key: t.topologyId,
                        type: 'button',
                        className: `ama-cua-tab${selectedTopo && selectedTopo.topologyId === t.topologyId ? ' on' : ''}`,
                        onClick: () => setActiveTopoId(t.topologyId),
                      },
                      `${t.title || t.topologyId} (r${t.revision || 1} · ${t.runsCount || 0}次)`,
                    ),
                  ),
                  selectedTopo
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'ama-btn dn',
                          style: { padding: '2px 8px', fontSize: '0.78em', marginLeft: 'auto' },
                          title: 'R-5 急停并排干当前动态拓扑',
                          onClick: () => onStopTopology(selectedTopo.topologyId),
                        },
                        h(Icon, { name: 'stop', size: 12 }),
                        '急停拓扑',
                      )
                    : null,
                )
              : null,
            h(
              'div',
              { className: 'ama-comfy-wrap' },
              topoNodes.length > 0
                ? h(
                    'div',
                    { className: 'ama-comfy-stage', style: { width: `${canvasW}px`, height: `${canvasH}px` } },
                    h(
                      'svg',
                      { className: 'ama-comfy-svg', viewBox: `0 0 ${canvasW} ${canvasH}`, 'aria-hidden': true },
                      ...topoEdges.map((e, idx) => {
                        const src = nodeCoords[e.fromNodeId]
                        const dst = nodeCoords[e.toNodeId]
                        if (!src || !dst) return null
                        const x1 = src.x + nodeWidth
                        const y1 = src.y + Math.round(nodeHeight / 2)
                        const x2 = dst.x
                        const y2 = dst.y + Math.round(nodeHeight / 2)
                        const d = computeComfyBezierPath(x1, y1, x2, y2)
                        const edgeKind = e.edgeKind || 'workspace'
                        const isDirect = edgeKind === 'direct' || edgeKind === 'typed-edge' || edgeKind === 'media-edge' || edgeKind === 'expression-exit'
                        const activePulse = Boolean(e.isPulsing && !st.disconnected)
                        const edgeLabelMap = {
                          'typed-edge': '类型边',
                          'gw-ingress': 'GW入站',
                          'gw-control': 'GW控制',
                          'session-edge': '会话边',
                          'media-edge': '媒体轨',
                          'external-channel': '外渠道',
                          'expression-exit': '表达出口',
                          direct: '直连',
                          workspace: '工作空间',
                        }
                        const kindLabel = edgeLabelMap[edgeKind] || edgeKind
                        const telemetrySuffix =
                          e.telemetryState === 'disconnected' || st.disconnected
                            ? ' · 遥测断开'
                            : e.telemetryState === 'failed'
                              ? ' · 失败'
                              : e.telemetryState === 'waiting'
                                ? ' · 等待'
                                : e.telemetryState === 'stopped'
                                  ? ' · 已停'
                                  : e.telemetryState === 'unknown'
                                    ? ' · 遥测未知'
                                    : ''
                        const mediaSuffix =
                          e.mediaAggregate && typeof e.mediaAggregate.fps === 'number'
                            ? ` (${e.mediaAggregate.fps}fps)`
                            : ''
                        const midX = Math.round((x1 + x2) / 2)
                        const midY = Math.round((y1 + y2) / 2) - 5
                        return h(
                          React.Fragment,
                          { key: e.edgeId || `edge-${idx}` },
                          h('path', {
                            d,
                            className: `${isDirect ? 'ama-comfy-edge-direct' : 'ama-comfy-edge-ws'}${activePulse ? ' ama-comfy-edge-pulse' : ''}`,
                          }),
                          h(
                            'text',
                            {
                              x: midX,
                              y: midY,
                              textAnchor: 'middle',
                              fill: e.telemetryState === 'failed' ? '#dc2626' : isDirect ? '#4d6bfe' : '#b45309',
                              fontSize: '10',
                            },
                            `${kindLabel}${e.handoffCount > 0 ? ` ×${e.handoffCount}` : ''}${mediaSuffix}${telemetrySuffix}`,
                          ),
                        )
                      }),
                    ),
                    ...Object.keys(nodeCoords).map((nid) => {
                      const pos = nodeCoords[nid]
                      const n = pos.node
                      const isSel = focusNodeId === n.nodeId || focusNodeId === n.instanceId
                      const catCls = `cat-${n.category || 'processing'}`
                      return h(
                        'button',
                        {
                          key: n.instanceId || n.nodeId,
                          type: 'button',
                          className: `ama-comfy-node ${catCls}${isSel ? ' sel' : ''}`,
                          style: { left: `${pos.x}px`, top: `${pos.y}px` },
                          onClick: () => onSelectNode(n.nodeId, selectedTopo ? selectedTopo.topologyId : null),
                        },
                        h(
                          'div',
                          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' } },
                          h('strong', { style: { fontSize: '0.82em', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, n.nodeId),
                          h('span', { className: 'ama-tl-badge', style: { fontSize: '0.68em' } }, n.inFlight > 0 ? '运行' : n.status || '就绪'),
                        ),
                        h(
                          'div',
                          { style: { fontSize: '0.72em', color: 'var(--ama-ink3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                          n.capabilityId || n.category,
                        ),
                        h(
                          'div',
                          { className: 'ama-comfy-ports' },
                          h('span', { className: 'ama-comfy-port' }, h('i'), (n.portsIn && n.portsIn[0]) || 'in'),
                          h('span', { className: 'ama-comfy-port' }, (n.portsOut && n.portsOut[0]) || 'out', h('i')),
                        ),
                      )
                    }),
                  )
                : h(
                    'div',
                    { style: { padding: '24px', textAlign: 'center', color: 'var(--ama-ink4)', fontSize: '0.84em' } },
                    '当前暂无已挂载动态拓扑节点；一旦由主脑编排或前台对话启动，将实时以 ComfyUI 节点流呈现。',
                  ),
            ),
            selectedTopo && Array.isArray(selectedTopo.compileRejections) && selectedTopo.compileRejections.length > 0
              ? h(
                  'div',
                  { className: 'ama-err-boundary', style: { margin: '0 0 10px' } },
                  h('div', { className: 'ama-err-title' }, `机械编译拒绝诊断 (${selectedTopo.compileRejections.length})`),
                  ...selectedTopo.compileRejections.map((r, i) =>
                    h('div', { key: `rej-${i}`, className: 'ama-err-msg' }, `[${r.check}] ${r.path}: ${r.reason}`),
                  ),
                )
              : null,
            activeWatches.length > 0
              ? h(
                  React.Fragment,
                  null,
                  h('h4', null, `活跃感官盯梢 (${activeWatches.length})`),
                  h(
                    'div',
                    { style: { display: 'flex', flexWrap: 'wrap', gap: '5px', marginBottom: '8px' } },
                    ...activeWatches.map((w) =>
                      h(
                        'span',
                        { key: w.watchId, className: 'ama-cua-tab' },
                        `${w.stream || 'vision'}: ${String(w.condition || '').slice(0, 28)}`,
                        h(
                          'button',
                          {
                            type: 'button',
                            style: { border: 0, background: 'transparent', cursor: 'pointer', padding: '0 2px', color: 'var(--ama-coral)' },
                            title: '手动撤除此盯梢',
                            onClick: () => onRemoveWatch(w.watchId),
                          },
                          h(Icon, { name: 'x', size: 11 }),
                        ),
                      ),
                    ),
                  ),
                )
              : null,
            h('h4', null, '当前探照灯焦点（Focus Viewport / inspect()）'),
            h(
              'div',
              {
                style: {
                  padding: '9px',
                  borderRadius: '8px',
                  background: 'var(--dsw-alias-bg-layer-2, #f8fafc)',
                  border: '1px solid var(--dsw-alias-border-l2, rgba(15,23,42,.08))',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                },
              },
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
                h('strong', { style: { fontSize: '0.86em' } }, focusNodeId || '未选择节点'),
                insp && insp.evidenceDepth ? h('span', { className: 'ama-tl-badge ama-num' }, insp.evidenceDepth) : null,
              ),
              h(
                'div',
                { style: { display: 'flex', flexWrap: 'wrap', gap: '5px' } },
                h('button', { type: 'button', className: 'ama-btn gh', style: { padding: '2px 8px', fontSize: '0.78em' }, onClick: () => onSendNodeControl(focusNodeId, 'pause') }, '暂停'),
                h('button', { type: 'button', className: 'ama-btn gh', style: { padding: '2px 8px', fontSize: '0.78em' }, onClick: () => onSendNodeControl(focusNodeId, 'resume') }, '恢复'),
                focusNodeId && focusNodeId.startsWith('dsh-session:')
                  ? h('button', { type: 'button', className: 'ama-btn gh', style: { padding: '2px 8px', fontSize: '0.78em' }, onClick: () => onOpenSession(focusNodeId.slice('dsh-session:'.length)) }, '一键接管')
                  : null,
                h('button', { type: 'button', className: 'ama-btn dn', style: { padding: '2px 8px', fontSize: '0.78em' }, onClick: () => onSendNodeControl(focusNodeId, 'cancelAndDrain') }, '急停排干'),
              ),
              ctrlStatus ? h('div', { style: { fontSize: '0.78em', color: 'var(--ama-ink2)' } }, ctrlStatus) : null,
              h('pre', { style: { margin: 0, maxHeight: '120px', overflow: 'auto', fontSize: '0.75em', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, slicePreview),
            ),
            h('h4', null, `全局工作空间闭环 · 活跃节点 (${focusNodes.length})`),
            focusNodes.length > 0
              ? h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '8px' } },
                  ...focusNodes.map((n) =>
                    h(
                      'button',
                      {
                        key: n.nodeId,
                        type: 'button',
                        className: 'ama-btn gh',
                        style: {
                          justifyContent: 'space-between',
                          textAlign: 'left',
                          padding: '5px 8px',
                          borderColor: n.nodeId === focusNodeId ? 'var(--dsw-alias-brand-primary, #4d6bfe)' : undefined,
                        },
                        onClick: () => onSelectNode(n.nodeId, null),
                      },
                      h('span', { style: { fontSize: '0.82em', fontWeight: n.nodeId === focusNodeId ? 600 : 400 } }, n.label || n.nodeId),
                      h('span', { className: 'ama-tl-badge', style: { fontSize: '0.72em' } }, (n.channels || []).slice(0, 2).join(', ') || n.category),
                    ),
                  ),
                )
              : null,
            h(
              'dl',
              { className: 'ama-kv ama-num' },
              h('dt', null, '代次 / 帧'),
              h('dd', null, `G#${st.generation} · Frame #${wsFrameRev}`),
              h('dt', null, '已注册组件'),
              h('dd', null, String((st.serverState && st.serverState.registeredComponentCount) || 0)),
              h('dt', null, '投递 / 回执'),
              h('dd', null, deliveryStats ? `${deliveryStats.totalDeliveries} / ${deliveryStats.appliedCount}` : '0 / 0'),
            ),
          )
        }

        function CuaWorkerViewportView(props) {
          const st = useAmadeusStore()
          const onControlDisplay = props.onControlDisplay
          const onOpenSession = props.onOpenSession
          const vm = st.displayViewModel || null
          const cua = (vm && vm.cua) || {
            tabs: [],
            activeTabId: null,
            carousel: { enabled: true, intervalMs: 8000, manualPinnedTabId: null, alertPinnedTabId: null, alertReason: null, pausedReason: 'single-tab', rotationCount: 0 },
          }
          const tabs = Array.isArray(cua.tabs) ? cua.tabs : []
          const activeTab = tabs.find((t) => t.tabId === cua.activeTabId) || tabs[0] || null
          const carousel = cua.carousel || {}
          const [frameInfo, setFrameInfo] = React.useState(null)
          const hasNativeFrameForwarding = Boolean(getService('frameForwarding') && activeTab && activeTab.frameRxId)

          React.useEffect(() => {
            if (!activeTab) {
              setFrameInfo(null)
              return undefined
            }
            let alive = true
            const fetchFrame = async () => {
              try {
                const r = await fetch(`/amadeus-studio/api/display/cua-frame?sessionId=${encodeURIComponent(activeTab.sessionId)}`)
                const j = await r.json().catch(() => null)
                if (alive && r.ok && j && j.ok) setFrameInfo(j)
              } catch {}
            }
            void fetchFrame()
            const timer = setInterval(() => void fetchFrame(), 2500)
            return () => {
              alive = false
              clearInterval(timer)
            }
          }, [activeTab && activeTab.sessionId])

          const isPinned = Boolean(activeTab && carousel.manualPinnedTabId === activeTab.tabId)
          const isAlertPreempted = Boolean(carousel.alertPinnedTabId)
          const pausedText =
            carousel.pausedReason === 'alert-preempt'
              ? `异常/等待抢占置顶（${carousel.alertReason === 'approval' ? '待审批' : carousel.alertReason === 'question' ? '待选择' : '报错'}）`
              : carousel.pausedReason === 'manual-pin'
                ? '已手动锁定当前 Worker'
                : carousel.pausedReason === 'disabled'
                  ? '轮播已关闭'
                  : tabs.length <= 1
                    ? '单路画面（多路并行时自动巡检）'
                    : `保安监控自动轮播中（${Math.round((carousel.intervalMs || 8000) / 1000)}s · 第 ${carousel.rotationCount || 0} 轮）`

          const pendingForActive = (Array.isArray(st.pendingApprovals) ? st.pendingApprovals : []).filter(
            (a) => a && a.status === 'pending' && activeTab && a.sessionId === activeTab.sessionId,
          )

          return h(
            'div',
            { className: 'ama-insp-bd', 'data-amadeus-view': 'cua' },
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '7px 9px',
                  borderRadius: '8px',
                  marginBottom: '8px',
                  background: isAlertPreempted ? 'rgba(220,38,38,.09)' : 'var(--ama-soft)',
                  border: `1px solid ${isAlertPreempted ? 'rgba(220,38,38,.4)' : 'var(--ama-line)'}`,
                },
              },
              h('span', { style: { fontSize: '0.8em', fontWeight: 600, flex: '1 1 180px' } }, pausedText),
              h(
                'button',
                {
                  type: 'button',
                  className: `ama-btn ${carousel.enabled ? 'pri' : 'gh'}`,
                  style: { padding: '2px 8px', fontSize: '0.76em' },
                  onClick: () => onControlDisplay({ action: 'set-carousel', enabled: !carousel.enabled }),
                },
                h(Icon, { name: carousel.enabled ? 'pause' : 'play', size: 12 }),
                carousel.enabled ? '暂停轮播' : '开启轮播',
              ),
              h(
                'select',
                {
                  value: String(carousel.intervalMs || 8000),
                  onChange: (e) => onControlDisplay({ action: 'set-carousel', intervalMs: Number(e.target.value) }),
                  style: { fontSize: '0.76em', padding: '2px 6px', borderRadius: '6px', border: '1px solid var(--ama-line)', background: 'var(--ama-paper)', color: 'var(--ama-ink)' },
                },
                h('option', { value: '5000' }, '5s/路'),
                h('option', { value: '8000' }, '8s/路'),
                h('option', { value: '15000' }, '15s/路'),
              ),
              activeTab
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: `ama-btn ${isPinned ? 'pri' : 'gh'}`,
                      style: { padding: '2px 8px', fontSize: '0.76em' },
                      onClick: () => onControlDisplay({ action: 'pin-cua-tab', tabId: isPinned ? null : activeTab.tabId }),
                    },
                    h(Icon, { name: 'pin', size: 12 }),
                    isPinned ? '解除锁定' : '锁定画面',
                  )
                : null,
              tabs.length > 1
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'ama-btn gh',
                      style: { padding: '2px 8px', fontSize: '0.76em' },
                      onClick: () => onControlDisplay({ action: 'rotate-carousel-next' }),
                    },
                    '切下一路',
                  )
                : null,
            ),
            tabs.length > 0
              ? h(
                  'div',
                  { className: 'ama-cua-tabs' },
                  ...tabs.map((tab) => {
                    const hasAlert = Boolean(tab.alertReason)
                    const labelSuffix =
                      tab.alertReason === 'approval'
                        ? ' [待审批]'
                        : tab.alertReason === 'question'
                          ? ' [待确认]'
                          : tab.alertReason === 'error'
                            ? ' [异常]'
                            : ''
                    return h(
                      'button',
                      {
                        key: tab.tabId,
                        type: 'button',
                        className: `ama-cua-tab${activeTab && activeTab.tabId === tab.tabId ? ' on' : ''}${hasAlert ? ' alert' : ''}`,
                        onClick: () => onControlDisplay({ action: 'select-cua-tab', tabId: tab.tabId }),
                      },
                      hasAlert ? h(Icon, { name: 'alert', size: 12 }) : h(Icon, { name: 'screen', size: 12 }),
                      `${tab.title}${labelSuffix}`,
                    )
                  }),
                )
              : null,
            activeTab
              ? h(
                  React.Fragment,
                  null,
                  h(
                    'div',
                    { className: 'ama-cua-stage' },
                    h(
                      'span',
                      { className: 'ama-cua-badge' },
                      hasNativeFrameForwarding
                        ? `DSH FrameForwarding 共享纹理 · ${activeTab.appName || activeTab.title}`
                        : `低频窗口快照回落 (Snapshot Fallback) · ${activeTab.appName || activeTab.title}`,
                    ),
                    frameInfo && frameInfo.dataUrl
                      ? h('img', { src: frameInfo.dataUrl, alt: activeTab.title })
                      : h(
                          'div',
                          { style: { padding: '28px 16px', textAlign: 'center', fontSize: '0.82em', color: '#94a3b8' } },
                          `正在等待 ${activeTab.title} 的 CUA 画面帧（不干扰 DSH 原生会话操作窗口）`,
                        ),
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginBottom: '8px' } },
                    h('span', { className: 'ama-tl-badge' }, `状态: ${activeTab.status}`),
                    activeTab.windowId ? h('span', { className: 'ama-tl-badge ama-num' }, `HWND:${activeTab.windowId}`) : null,
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'ama-btn gh',
                        style: { padding: '2px 8px', fontSize: '0.78em', marginLeft: 'auto' },
                        onClick: () => onOpenSession(activeTab.sessionId),
                      },
                      '打开原生会话',
                    ),
                  ),
                  activeTab.errorMessage
                    ? h('div', { className: 'ama-err-boundary', style: { margin: '0 0 8px' } }, h('div', { className: 'ama-err-msg' }, activeTab.errorMessage))
                    : null,
                  pendingForActive.length > 0
                    ? h(
                        'div',
                        { style: { padding: '8px', borderRadius: '8px', border: '1px solid rgba(220,38,38,.35)', background: 'rgba(220,38,38,.06)', display: 'flex', flexDirection: 'column', gap: '6px' } },
                        h('strong', { style: { fontSize: '0.82em', color: '#b91c1c' } }, `此 Worker 有 ${pendingForActive.length} 项待审批操作（已自动置顶并暂停轮播）`),
                        h(
                          'div',
                          { style: { display: 'flex', gap: '6px' } },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'ama-btn pri',
                              style: { padding: '2px 10px', fontSize: '0.78em' },
                              onClick: () => void resolveNativeApproval(pendingForActive[0], 'approve'),
                            },
                            '允许一次',
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'ama-btn dn',
                              style: { padding: '2px 10px', fontSize: '0.78em' },
                              onClick: () => void resolveNativeApproval(pendingForActive[0], 'deny'),
                            },
                            '拒绝',
                          ),
                        ),
                      )
                    : null,
                )
              : h(
                  'div',
                  { style: { padding: '26px 12px', textAlign: 'center', color: 'var(--ama-ink4)', fontSize: '0.84em' } },
                  '当前无活跃并行 Worker 视窗；派发后台 Worker 或 CUA 任务后将自动分标签呈现，并支持保安监控式自动轮播。',
                ),
          )
        }

        function CompletionReportsView(props) {
          const st = useAmadeusStore()
          const onControlDisplay = props.onControlDisplay
          const onOpenSession = props.onOpenSession
          const onInsertReference = props.onInsertReference
          const onOpenTimeline = props.onOpenTimeline
          const [copiedId, setCopiedId] = React.useState(null)
          const vm = st.displayViewModel || null
          const repState = (vm && vm.reports) || { items: [], filteredItems: [], unreadCount: 0, totalCount: 0, filter: { status: 'all', includeArchived: false } }
          const items = Array.isArray(repState.filteredItems) ? repState.filteredItems : []
          const filter = repState.filter || { status: 'all', includeArchived: false }

          const copySummary = (rep) => {
            const txt = `[${rep.status}] ${rep.title}\n${rep.summary}`
            try {
              if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                void navigator.clipboard.writeText(txt)
              }
            } catch {}
            setCopiedId(rep.reportId)
            setTimeout(() => setCopiedId((cur) => (cur === rep.reportId ? null : cur)), 1500)
          }

          return h(
            'div',
            { className: 'ama-insp-bd', 'data-amadeus-view': 'reports' },
            h(
              'div',
              { style: { display: 'flex', flexWrap: 'wrap', gap: '5px', alignItems: 'center', marginBottom: '10px' } },
              ...['all', 'completed', 'failed', 'cancelled'].map((statusVal) =>
                h(
                  'button',
                  {
                    key: statusVal,
                    type: 'button',
                    className: `ama-cua-tab${filter.status === statusVal ? ' on' : ''}`,
                    onClick: () => onControlDisplay({ action: 'set-report-filter', status: statusVal }),
                  },
                  statusVal === 'all' ? '全部' : statusVal === 'completed' ? '已完成' : statusVal === 'failed' ? '失败' : '已取消',
                ),
              ),
              h(
                'label',
                { style: { marginLeft: 'auto', fontSize: '0.78em', display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer', color: 'var(--ama-ink2)' } },
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(filter.includeArchived),
                  onChange: (e) => onControlDisplay({ action: 'set-report-filter', includeArchived: Boolean(e.target.checked) }),
                }),
                '含已归档',
              ),
            ),
            items.length > 0
              ? items.map((rep) =>
                  h(
                    'article',
                    { key: rep.reportId, className: `ama-rep-card${!rep.read ? ' unread' : ''}` },
                    h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                      h('strong', { style: { fontSize: '0.88em', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, rep.title),
                      h(
                        'span',
                        {
                          className: 'ama-tl-badge',
                          style: { color: rep.status === 'failed' ? '#dc2626' : rep.status === 'completed' ? '#15803d' : undefined },
                        },
                        rep.status === 'completed' ? '已完成' : rep.status === 'failed' ? '失败' : rep.status === 'cancelled' ? '已取消' : rep.status,
                      ),
                    ),
                    h('div', { style: { fontSize: '0.82em', color: 'var(--ama-ink2)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, rep.summary || '（无详细摘要）'),
                    Array.isArray(rep.provenanceLinks) && rep.provenanceLinks.length > 0
                      ? h(
                          'div',
                          { className: 'ama-rep-links' },
                          ...rep.provenanceLinks.map((lnk, li) =>
                            h(
                              'button',
                              {
                                key: `${rep.reportId}-lnk-${li}`,
                                type: 'button',
                                className: 'ama-tl-badge',
                                style: { cursor: 'pointer' },
                                title: `溯源 ${lnk.kind}: ${lnk.target}`,
                                onClick: () => {
                                  if (lnk.kind === 'session') onOpenSession(lnk.target)
                                  else if (lnk.kind === 'file' && typeof onInsertReference === 'function') onInsertReference(`@"${lnk.target}"`)
                                  else if (typeof onOpenTimeline === 'function') onOpenTimeline(rep.sessionId || null)
                                },
                              },
                              h(Icon, { name: lnk.kind === 'file' ? 'file' : lnk.kind === 'session' ? 'message' : 'clock', size: 11 }),
                              ` ${lnk.label}`,
                            ),
                          ),
                        )
                      : null,
                    h(
                      'div',
                      { style: { display: 'flex', gap: '6px', alignItems: 'center', marginTop: '2px' } },
                      h('span', { style: { fontSize: '0.74em', color: 'var(--ama-ink4)' } }, rep.createdAt ? new Date(rep.createdAt).toLocaleTimeString() : ''),
                      h('span', { style: { flex: 1 } }),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'ama-btn gh',
                          style: { padding: '2px 7px', fontSize: '0.75em' },
                          onClick: () => copySummary(rep),
                        },
                        h(Icon, { name: 'copy', size: 11 }),
                        copiedId === rep.reportId ? '已复制' : '复制摘要',
                      ),
                      !rep.read
                        ? h(
                            'button',
                            {
                              type: 'button',
                              className: 'ama-btn gh',
                              style: { padding: '2px 7px', fontSize: '0.75em' },
                              onClick: () => onControlDisplay({ action: 'mark-report-read', reportId: rep.reportId, read: true }),
                            },
                            h(Icon, { name: 'check', size: 11 }),
                            '已读',
                          )
                        : null,
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'ama-btn gh',
                          style: { padding: '2px 7px', fontSize: '0.75em' },
                          onClick: () => onControlDisplay({ action: 'archive-report', reportId: rep.reportId, archived: !rep.archived }),
                        },
                        h(Icon, { name: 'archive', size: 11 }),
                        rep.archived ? '取消归档' : '归档',
                      ),
                    ),
                  ),
                )
              : h(
                  'div',
                  { style: { padding: '26px 12px', textAlign: 'center', color: 'var(--ama-ink4)', fontSize: '0.84em' } },
                  '暂无符合筛选条件的完成报告；后台长程任务或并行 Worker 结束后将自动归集到此处。',
                ),
          )
        }

        function AmadeusTopologyFocusPanel(props) {
          const st = useAmadeusStore()
          const onClose = props && props.onClose
          const initialView = (props && props.initialView) || 'topology'
          const [activeView, setActiveView] = React.useState(initialView)
          const [focusSnap, setFocusSnap] = React.useState(null)
          const [ctrlStatus, setCtrlStatus] = React.useState('')

          React.useEffect(() => {
            if (props && props.initialView) setActiveView(props.initialView)
          }, [props && props.initialView])

          const mirrorSessionId = resolveSpotlightTargetSessionId(st)
          const spotlight = st.workspaceSpotlight || (st.serverState && st.serverState.workspaceSpotlight) || null

          const loadDisplayAndFocus = React.useCallback(async () => {
            try {
              const [rDisp, rFocus] = await Promise.all([
                fetch('/amadeus-studio/api/display/state').catch(() => null),
                fetch('/amadeus-studio/api/focus/viewport').catch(() => null),
              ])
              if (rDisp && rDisp.ok) {
                const jd = await rDisp.json().catch(() => null)
                if (jd && jd.ok && jd.viewModel) store.setState({ displayViewModel: jd.viewModel })
              }
              if (rFocus && rFocus.ok) {
                const jf = await rFocus.json().catch(() => null)
                if (jf && jf.ok) setFocusSnap(jf)
              }
            } catch {}
          }, [])

          React.useEffect(() => {
            void loadDisplayAndFocus()
          }, [loadDisplayAndFocus])

          const sendDisplayControl = React.useCallback(async (cmd) => {
            try {
              const r = await fetch('/amadeus-studio/api/display/control', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(cmd),
              })
              const j = await r.json().catch(() => null)
              if (r.ok && j && j.viewModel) store.setState({ displayViewModel: j.viewModel })
            } catch {}
          }, [])

          const selectFocusNode = async (nodeId, topologyId) => {
            try {
              const r = await fetch('/amadeus-studio/api/focus/select', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nodeId }),
              })
              const j = await r.json().catch(() => null)
              if (r.ok && j && j.snapshot) setFocusSnap(j.snapshot)
              void sendDisplayControl({
                action: 'select-topology-node',
                topologyId: topologyId || null,
                nodeId,
                inspect: (j && j.snapshot && j.snapshot.inspection) || null,
              })
            } catch {}
          }

          const sendNodeControl = async (nodeId, action) => {
            if (!nodeId) return
            setCtrlStatus(`执行 ${action}...`)
            try {
              const r = await fetch('/amadeus-studio/api/nodes/control', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nodeId, action, reason: `focus-viewport-${action}` }),
              })
              const j = await r.json().catch(() => null)
              setCtrlStatus(j && j.ok ? `${action} 已生效 (${(j.receipts || []).map((x) => x.state).join(' -> ')})` : `${action} 失败`)
              void loadDisplayAndFocus()
            } catch {
              setCtrlStatus(`${action} 请求异常`)
            }
          }

          const stopTopologyNow = async (topologyId) => {
            if (!topologyId) return
            setCtrlStatus(`正在排干拓扑 ${topologyId}...`)
            try {
              const r = await fetch('/amadeus-studio/api/topology/stop', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ topologyId, reason: 'sidebar-emergency-stop' }),
              })
              const j = await r.json().catch(() => null)
              setCtrlStatus(j && j.ok ? `拓扑 ${topologyId} 已排干停止` : `停止失败: ${(j && j.error) || 'unknown'}`)
              void loadDisplayAndFocus()
            } catch {
              setCtrlStatus('急停拓扑请求异常')
            }
          }

          const removeWatchNow = async (watchId) => {
            if (!watchId) return
            try {
              await fetch('/amadeus-studio/api/vision/watch/remove', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ watchId }),
              })
              void loadDisplayAndFocus()
            } catch {}
          }

          const openInNativeRightSidebar = () => {
            const tabKind = activeView === 'cua' ? 'amadeus-cua' : activeView === 'reports' ? 'amadeus-reports' : 'amadeus-topology'
            try {
              const sr = getService('sidebarRight')
              if (sr && typeof sr.openTab === 'function') {
                sr.openTab(tabKind)
                return
              }
              const sid = mirrorSessionId || st.inspectedSessionId || st.activeSessionId
              if (sr && sid && typeof sr.openTabIn === 'function') {
                sr.openTabIn(sid, tabKind)
              }
            } catch (err) {
              console.warn('[Amadeus][sidebarRight] openTab failed:', err)
            }
          }

          const handleWorkbenchControlAction = async (item, action) => {
            if (!item) return { ok: false, error: 'missing-item', receipts: [] }
            if (action === 'stop' && item.topologyId) {
              const r = await fetch('/amadeus-studio/api/topology/stop', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ topologyId: item.topologyId, reason: 'planb-workbench-stop' }),
              })
              const j = await r.json().catch(() => null)
              void loadDisplayAndFocus()
              return j || { ok: false, error: 'invalid-response', receipts: [] }
            }
            const r = await fetch('/amadeus-studio/api/nodes/control', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ nodeId: item.nodeId || item.id, action, reason: `planb-workbench-${action}` }),
            })
            const j = await r.json().catch(() => null)
            void loadDisplayAndFocus()
            return j || { ok: false, error: 'invalid-response', receipts: [] }
          }

          const vm = st.displayViewModel || null
          const hasCuaAlert = Boolean(vm && vm.cua && vm.cua.carousel && vm.cua.carousel.alertPinnedTabId)
          const unreadReports = (vm && vm.reports && vm.reports.unreadCount) || 0
          const workbenchDecisions = [
            ...(Array.isArray(st.pendingApprovals)
              ? st.pendingApprovals.map((a, i) => ({
                  id: (a && (a.approvalId || a.id)) || `ap-${i}`,
                  kind: 'approval',
                  title: (a && (a.toolName || a.title)) || '待审批操作',
                  detail: (a && (a.reason || a.detail)) || '',
                  sessionId: (a && a.sessionId) || null,
                }))
              : []),
            ...(Array.isArray(st.pendingUserQuestions)
              ? st.pendingUserQuestions
                  .filter((q) => q && (q.status === 'pending' || q.state === 'open' || q.state === 'pending'))
                  .map((q, i) => ({
                    id: q.questionId || q.id || `q-${i}`,
                    kind: 'question',
                    title: q.title || q.prompt || '待回答问题',
                    detail: q.prompt || '',
                    sessionId: q.sessionId || null,
                  }))
              : []),
          ]
          const workbenchInProgress =
            vm && vm.topology && Array.isArray(vm.topology.items)
              ? vm.topology.items.map((t) => ({
                  id: t.topologyId,
                  kind: 'topology',
                  title: t.title || t.topologyId,
                  status: t.status || 'active',
                  topologyId: t.topologyId,
                  sessionId: (Array.isArray(t.nodes) && t.nodes.find((n) => n && n.boundSessionId)?.boundSessionId) || null,
                  canControl: true,
                }))
              : []
          const workbenchResults =
            vm && vm.reports && Array.isArray(vm.reports.filteredItems) ? vm.reports.filteredItems : []

          return h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                height: '100%',
                background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
                color: 'var(--dsw-alias-label-primary, #0f172a)',
                fontSize: 'var(--dsh-font-size-base, 14px)',
              },
            },
            h(
              'div',
              {
                className: 'ama-insp-hd',
                style: {
                  background: 'var(--dsw-alias-bg-layer-2, #f8fafc)',
                  borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(15,23,42,.08))',
                },
              },
              h('strong', null, 'Amadeus 主体工作台'),
              h('span', { className: 'ama-sp' }),
              h('button', { type: 'button', className: 'ama-ib', title: '刷新展示投影', onClick: () => void loadDisplayAndFocus() }, h(Icon, { name: 'refresh', size: 14 })),
              h('button', { type: 'button', className: 'ama-ib', title: '在 DSH 原生右侧栏打开', onClick: openInNativeRightSidebar }, h(Icon, { name: 'expand', size: 14 })),
              onClose ? h('button', { type: 'button', className: 'ama-ib', onClick: onClose }, h(Icon, { name: 'x', size: 15 })) : null,
            ),
            h(
              'div',
              { className: 'ama-disp-tabs', role: 'tablist' },
              h(
                'button',
                {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': activeView === 'workbench',
                  className: `ama-disp-tab${activeView === 'workbench' ? ' on' : ''}`,
                  onClick: () => setActiveView('workbench'),
                },
                h(Icon, { name: 'shield', size: 13 }),
                '四区工作台',
              ),
              h(
                'button',
                {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': activeView === 'topology',
                  className: `ama-disp-tab${activeView === 'topology' ? ' on' : ''}`,
                  onClick: () => {
                    setActiveView('topology')
                    void sendDisplayControl({ action: 'set-view', view: 'topology' })
                  },
                },
                h(Icon, { name: 'topo', size: 13 }),
                '拓扑画布',
              ),
              h(
                'button',
                {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': activeView === 'cua',
                  className: `ama-disp-tab${activeView === 'cua' ? ' on' : ''}`,
                  onClick: () => {
                    setActiveView('cua')
                    void sendDisplayControl({ action: 'set-view', view: 'cua' })
                  },
                },
                h(Icon, { name: 'screen', size: 13 }),
                'CUA 监控',
                hasCuaAlert ? h('span', { className: 'ama-disp-dot', title: '有 Worker 等待审批/确认或异常' }) : null,
              ),
              h(
                'button',
                {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': activeView === 'reports',
                  className: `ama-disp-tab${activeView === 'reports' ? ' on' : ''}`,
                  onClick: () => {
                    setActiveView('reports')
                    void sendDisplayControl({ action: 'set-view', view: 'reports' })
                  },
                },
                h(Icon, { name: 'file', size: 13 }),
                unreadReports > 0 ? `报告 (${unreadReports})` : '完成报告',
              ),
            ),
            activeView === 'workbench'
              ? h(AmadeusPlanBPrimeWorkbench, {
                  stage: {
                    personaTitle: 'Amadeus',
                    speaking: Boolean(st.isSpeaking),
                    voiceCallActive: Boolean(st.voiceCallActive),
                    assistantText: (st.assistantTrack && st.assistantTrack.text) || '我在。',
                    canBargeIn: Boolean(st.isSpeaking),
                  },
                  decisions: workbenchDecisions,
                  inProgress: workbenchInProgress,
                  verifiedResults: workbenchResults,
                  spotlightHint: spotlight,
                  onOpenSession: openDshSession,
                  onControlAction: handleWorkbenchControlAction,
                  renderTopologyDrawer: () =>
                    h(ComfyTopologyCanvasView, {
                      focusSnap,
                      ctrlStatus,
                      onSelectNode: selectFocusNode,
                      onSendNodeControl: sendNodeControl,
                      onStopTopology: stopTopologyNow,
                      onRemoveWatch: removeWatchNow,
                      onOpenSession: openDshSession,
                    }),
                  renderCuaDrawer: () =>
                    h(CuaWorkerViewportView, {
                      onControlDisplay: sendDisplayControl,
                      onOpenSession: openDshSession,
                    }),
                })
              : activeView === 'topology'
                ? h(
                    AmadeusErrorBoundary,
                    { viewName: 'topology', title: '动态拓扑画布' },
                    h(ComfyTopologyCanvasView, {
                      focusSnap,
                      ctrlStatus,
                      onSelectNode: selectFocusNode,
                      onSendNodeControl: sendNodeControl,
                      onStopTopology: stopTopologyNow,
                      onRemoveWatch: removeWatchNow,
                      onOpenSession: openDshSession,
                    }),
                  )
                : activeView === 'cua'
                  ? h(
                      AmadeusErrorBoundary,
                      { viewName: 'cua', title: 'CUA 并行监控视窗' },
                      h(CuaWorkerViewportView, {
                        onControlDisplay: sendDisplayControl,
                        onOpenSession: openDshSession,
                      }),
                    )
                  : h(
                      AmadeusErrorBoundary,
                      { viewName: 'reports', title: '结构化完成报告' },
                      h(CompletionReportsView, {
                        onControlDisplay: sendDisplayControl,
                        onOpenSession: openDshSession,
                        onInsertReference: props && props.onInsertReference,
                        onOpenTimeline: props && props.onOpenTimeline,
                      }),
                    ),
          )
        }

        function AmadeusCuaViewportPanel(props) {
          return h(AmadeusTopologyFocusPanel, Object.assign({}, props || {}, { initialView: 'cua' }))
        }

        function AmadeusReportsPanel(props) {
          return h(AmadeusTopologyFocusPanel, Object.assign({}, props || {}, { initialView: 'reports' }))
        }

        function AmadeusMainPanel(props) {
          return h(
            AmadeusErrorBoundary,
            { viewName: 'main', title: 'Amadeus 主界面' },
            h(AmadeusSurface, {
              form: 'studio',
              SessionProvider: props && props.SessionProvider,
              hostRenderSlot: props && props.renderSlot,
            }),
          )
        }

        function AmadeusSidebarPanel() {
          return h(AmadeusErrorBoundary, { viewName: 'sidebar', title: 'Amadeus 伴随面板' }, h(AmadeusSurface, { form: 'sidebar' }))
        }

        function AmadeusTimelinePanelGuarded(props) {
          return h(AmadeusErrorBoundary, { viewName: 'timeline', title: 'Amadeus 时间线' }, h(AmadeusTimelinePanel, props))
        }

        function AmadeusPurePetOverlay(props) {
          const onClose = props && props.onClose
          const st = useAmadeusStore()
          const [petText, setPetTextRaw] = React.useState(() => readPersistedDraft('pet').inputText || '')
          const setPetText = React.useCallback((nextOrFn) => {
            setPetTextRaw((prev) => {
              const val = typeof nextOrFn === 'function' ? nextOrFn(prev) : nextOrFn
              const str = typeof val === 'string' ? val : ''
              writePersistedDraftPatch('pet', { inputText: str })
              return str
            })
          }, [])
          const petStageRef = React.useRef(null)
          const l2dFile =
            (st.serverState && st.serverState.localCapabilities && st.serverState.localCapabilities.live2dReady
              ? st.serverState.localCapabilities.live2dModelFile
              : null) || null
          React.useEffect(() => {
            if (petStageRef.current && l2dFile) {
              void live2dCtrl.mountInto(petStageRef.current, l2dFile)
            }
          }, [l2dFile])
          return h(
            'div',
            { className: 'ama-pet-fallback' },
            h('div', { ref: petStageRef, style: { position: 'absolute', inset: 0, background: 'transparent' } }),
            h(
              'div',
              { className: 'ama-pet-fallback-hover' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'ama-btn gh',
                  onClick: () => (st.voiceCallActive ? stopContinuousMic() : void startContinuousMic()),
                },
                st.voiceCallActive ? '关麦' : '开麦',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'ama-btn gh',
                  onClick: () => {
                    if (onClose) onClose()
                    openAmadeusFullView()
                  },
                },
                '主面板',
              ),
              h(
                'button',
                { type: 'button', className: 'ama-btn gh', onClick: onClose },
                '收起',
              ),
            ),
            h(
              'div',
              { className: 'ama-pet-fallback-dock' },
              h('div', { style: { fontSize: '10.5px', color: 'var(--ama-ink4)', marginBottom: '3px' } }, 'DSH 内纯桌宠回退模式'),
              h('div', { style: { fontSize: '12.5px', color: 'var(--ama-ink)', marginBottom: '6px' } }, st.assistantTrack.text || '我在。'),
              h(
                'form',
                {
                  style: { display: 'flex', gap: '6px' },
                  onSubmit: (e) => {
                    e.preventDefault()
                    const v = petText.trim()
                    if (!v) return
                    const clearSubmittedPet = () => {
                      clearPersistedDraftFieldIfMatch('pet', 'inputText', v)
                      setPetTextRaw((cur) => (cur.trim() === v ? '' : cur))
                    }
                    void Promise.resolve(arbitrateAndDispatchTurn(v, 'text', { onAccepted: clearSubmittedPet }))
                  },
                },
                h('input', {
                  type: 'text',
                  value: petText,
                  onChange: (e) => setPetText(e.target.value),
                  placeholder: '说点什么...',
                  style: {
                    flex: 1,
                    minWidth: 0,
                    border: '1px solid var(--ama-line)',
                    borderRadius: '999px',
                    padding: '4px 10px',
                    background: 'var(--ama-canvas)',
                    color: 'var(--ama-ink)',
                    fontSize: '12px',
                    outline: 'none',
                  },
                }),
                h('button', { type: 'submit', className: 'ama-btn pri', style: { padding: '4px 10px' } }, '发送'),
              ),
            ),
          )
        }

        function AmadeusAmbientOverlay() {
          const st = useAmadeusStore()
          const pendingCount =
            (Array.isArray(st.pendingApprovals) ? st.pendingApprovals.length : 0) +
            (Array.isArray(st.pendingUserQuestions)
              ? st.pendingUserQuestions.filter((q) => q && (q.state === 'open' || q.state === 'pending')).length
              : 0) +
            (st.serverState &&
            st.serverState.sharedWorkspace &&
            Array.isArray(st.serverState.sharedWorkspace.pendingCheckpoints)
              ? st.serverState.sharedWorkspace.pendingCheckpoints.length
              : 0)

          if (!st.petOverlayOpen) {
            return pendingCount > 0
              ? h(
                  'div',
                  { className: 'ama-capsule' },
                  h(
                    'button',
                    {
                      id: 'cap',
                      type: 'button',
                      className: 'ama-cap-btn',
                      title: '打开 Amadeus 桌宠或处理待审批',
                      onClick: () => void launchDeskPetMode(),
                    },
                    h('span', { className: 'ama-cap-ring' }),
                    h('span', { className: 'ama-cap-dot' }),
                    h('span', { className: 'ama-cap-badge' }),
                  ),
                )
              : null
          }
          return h(AmadeusPurePetOverlay, { onClose: () => store.setState({ petOverlayOpen: false }) })
        }

        /* Official DSH Native Settings Section (`settings.section` + `plugins.bundle.config` slots). */
        function AmadeusSettingsSection() {
          const [form, setForm] = React.useState(() => ({ ...DEFAULT_CLIENT_SETTINGS }))
          const [models, setModels] = React.useState([])
          const [subagentPoolMeta, setSubagentPoolMeta] = React.useState({
            source: 'dsh-native',
            nativeAllowedModels: [],
            effectiveAllowedModels: [],
          })
          const [workspaces, setWorkspaces] = React.useState([])
          const [permOptions, setPermOptions] = React.useState([])
          const [modelsLoaded, setModelsLoaded] = React.useState(false)
          const [explicitClearModel, setExplicitClearModel] = React.useState(false)
          const [statusText, setStatusText] = React.useState('正在同步持久化配置...')
          const [saving, setSaving] = React.useState(false)

          const reloadSettings = React.useCallback(async () => {
            try {
              const [r, wsR, permR, subR] = await Promise.all([
                fetch('/amadeus-studio/api/settings'),
                fetch('/amadeus-studio/api/dsh/workspaces').catch(() => null),
                fetch('/amadeus-studio/api/dsh/permissions').catch(() => null),
                fetch('/amadeus-studio/api/dsh/subagent-models').catch(() => null),
              ])
              const d = await r.json()
              const wsD = wsR ? await wsR.json().catch(() => null) : null
              const permD = permR ? await permR.json().catch(() => null) : null
              const subD = subR ? await subR.json().catch(() => null) : null
              if (wsD && Array.isArray(wsD.workspaces)) setWorkspaces(wsD.workspaces)
              if (permD && Array.isArray(permD.options)) setPermOptions(permD.options)
              if (subD && subD.ok) {
                setSubagentPoolMeta({
                  source: subD.source || 'dsh-native',
                  nativeAllowedModels: Array.isArray(subD.nativeAllowedModels) ? subD.nativeAllowedModels : [],
                  effectiveAllowedModels: Array.isArray(subD.effectiveAllowedModels) ? subD.effectiveAllowedModels : [],
                })
              }
              if (d && d.settings) {
                setForm((prev) => ({ ...prev, ...d.settings }))
                setModels(Array.isArray(d.dshModels) ? d.dshModels : [])
                setModelsLoaded(true)
                setExplicitClearModel(false)
                setStatusText(`已加载配置（来源：${d.persistenceSource || 'local'}），保存后立即生效并跨重启保留。`)
              } else {
                setStatusText('暂未连接到 Amadeus Host，可先编辑并点击保存或重试。')
              }
            } catch (err) {
              setStatusText(`配置加载异常：${err && err.message ? err.message : String(err)}`)
            }
          }, [])

          React.useEffect(() => {
            void reloadSettings()
          }, [reloadSettings])

          const updateField = (key, val) => {
            setForm((prev) => ({ ...(prev || DEFAULT_CLIENT_SETTINGS), [key]: val }))
          }

          const handleSave = async () => {
            if (!form || saving) return
            setSaving(true)
            setStatusText('正在保存设置并经 K7 策略端口实时同步至各组件...')
            try {
              const payload = { ...form }
              if (explicitClearModel) {
                payload.clearDshModel = true
              } else if (!modelsLoaded && !payload.dshProvider && !payload.dshModel) {
                delete payload.dshProvider
                delete payload.dshModel
              }
              if (!modelsLoaded && !payload.personaStyle) {
                delete payload.personaStyle
              }
              const res = await fetch('/amadeus-studio/api/settings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
              })
              const json = await res.json()
              if (res.ok && json.ok && json.settings) {
                setForm((prev) => ({ ...prev, ...json.settings }))
                setExplicitClearModel(false)
                setStatusText(`已保存（${json.persistenceSource || 'local'}）并同步至运行期组件。`)
              } else {
                setStatusText(`保存失败：${json.error || '未知错误'}`)
              }
            } catch (err) {
              setStatusText(`保存异常：${err && err.message ? err.message : String(err)}`)
            } finally {
              setSaving(false)
            }
          }

          const fieldBox = {
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            padding: '12px 14px',
            borderRadius: '10px',
            border: '1px solid var(--dsw-alias-border-l2, rgba(15,23,42,.08))',
            background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
          }
          const labelStyle = {
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            fontSize: '12.5px',
            color: 'var(--dsw-alias-label-secondary, #475569)',
          }
          const inputStyle = {
            height: '34px',
            padding: '0 10px',
            borderRadius: '8px',
            border: '1px solid var(--dsw-alias-border-l3, #d1d5db)',
            background: 'var(--dsw-alias-bg-layer-2, #f8fafc)',
            color: 'var(--dsw-alias-label-primary, #0f172a)',
            fontSize: '13px',
          }

          const dshSelection = form.dshProvider && form.dshModel ? `${form.dshProvider}::${form.dshModel}` : ''

          return h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
                padding: '6px 4px 24px',
                maxWidth: '640px',
                color: 'var(--dsw-alias-label-primary, #0f172a)',
              },
            },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' } },
              h(
                'div',
                null,
                h('div', { style: { fontSize: '16px', fontWeight: 700 } }, 'Amadeus 随身秘书专属设置'),
                h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary, #64748b)', marginTop: '2px' } }, statusText),
              ),
              h(
                'button',
                {
                  type: 'button',
                  disabled: saving,
                  onClick: () => void handleSave(),
                  style: {
                    height: '34px',
                    padding: '0 14px',
                    borderRadius: '8px',
                    border: 'none',
                    background: 'var(--dsw-alias-brand-primary, #4d6bfe)',
                    color: '#ffffff',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: saving ? 'wait' : 'pointer',
                    whiteSpace: 'nowrap',
                  },
                },
                saving ? '保存中...' : '保存并同步',
              ),
            ),
            h(
              'div',
              { style: fieldBox },
              h('div', { style: { fontSize: '13px', fontWeight: 600 } }, '1. 模型与语音引擎（联动 DSH 原生模型目录）'),
              h(
                'label',
                { style: labelStyle },
                'DSH 模型覆盖（留空则跟随 DSH 默认推荐）',
                h(
                  'select',
                  {
                    value: dshSelection,
                    onChange: (e) => {
                      const v = e.target.value
                      if (!v) {
                        setExplicitClearModel(true)
                        updateField('dshProvider', '')
                        updateField('dshModel', '')
                      } else {
                        setExplicitClearModel(false)
                        const [p, m] = v.split('::')
                        updateField('dshProvider', p || '')
                        updateField('dshModel', m || '')
                      }
                    },
                    style: inputStyle,
                  },
                  h('option', { value: '' }, '跟随 DSH 自动推荐'),
                  ...models.map((m) =>
                    h(
                      'option',
                      { key: `${m.provider}::${m.model}`, value: `${m.provider}::${m.model}` },
                      `${m.providerName || m.provider} / ${m.modelName || m.model}`,
                    ),
                  ),
                ),
              ),
              h(
                'div',
                {
                  style: {
                    gridColumn: '1 / -1',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid var(--dsh-border-subtle, #e2e8f0)',
                    background: 'var(--dsh-bg-elevated, #f8fafc)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  },
                },
                h(
                  'div',
                  { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                  h(
                    'span',
                    { style: { fontSize: '12px', fontWeight: 600 } },
                    `子会话路由可用模型列表（对齐 DSH 子智能体模型列表 · 当前来源：${form.subagentAllowedModelsCustom ? '自定义模型池' : 'DSH 原生子智能体列表'}）`,
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      onClick: () => {
                        const synced = Array.isArray(subagentPoolMeta.nativeAllowedModels)
                          ? subagentPoolMeta.nativeAllowedModels.map((x) => ({ provider: x.provider, model: x.model }))
                          : []
                        updateField('subagentAllowedModels', synced)
                        updateField('subagentAllowedModelsCustom', false)
                      },
                      style: {
                        padding: '4px 10px',
                        borderRadius: '6px',
                        border: '1px solid var(--dsh-border-subtle, #cbd5e1)',
                        background: 'var(--dsh-bg-surface, #fff)',
                        fontSize: '12px',
                        cursor: 'pointer',
                      },
                    },
                    '同步 DSH 子智能体模型列表',
                  ),
                ),
                h(
                  'div',
                  { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } },
                  ...(models.length > 0 ? models : subagentPoolMeta.effectiveAllowedModels).map((m) => {
                    const activePool =
                      form.subagentAllowedModelsCustom && Array.isArray(form.subagentAllowedModels) && form.subagentAllowedModels.length > 0
                        ? form.subagentAllowedModels
                        : Array.isArray(form.subagentAllowedModels) && form.subagentAllowedModels.length > 0
                          ? form.subagentAllowedModels
                          : subagentPoolMeta.effectiveAllowedModels
                    const checked = activePool.some((x) => x.provider === m.provider && x.model === m.model)
                    return h(
                      'label',
                      {
                        key: `sub-pool-${m.provider}::${m.model}`,
                        style: {
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          padding: '4px 8px',
                          borderRadius: '999px',
                          border: checked ? '1px solid #3b82f6' : '1px solid var(--dsh-border-subtle, #cbd5e1)',
                          background: checked ? 'rgba(59,130,246,0.10)' : 'transparent',
                          fontSize: '12px',
                          cursor: 'pointer',
                        },
                      },
                      h('input', {
                        type: 'checkbox',
                        checked,
                        onChange: (ev) => {
                          const baseList = activePool.map((x) => ({ provider: x.provider, model: x.model }))
                          const nextList = ev.target.checked
                            ? [...baseList.filter((x) => !(x.provider === m.provider && x.model === m.model)), { provider: m.provider, model: m.model }]
                            : baseList.filter((x) => !(x.provider === m.provider && x.model === m.model))
                          updateField('subagentAllowedModels', nextList)
                          updateField('subagentAllowedModelsCustom', true)
                        },
                      }),
                      `${m.provider} / ${m.model}`,
                    )
                  }),
                ),
              ),
              h(
                'label',
                { style: labelStyle },
                '语音合成提供方与声线 ID（凭据与设置物理隔离）',
                h(
                  'select',
                  {
                    value: form.ttsProvider || 'fish-audio',
                    onChange: (e) => updateField('ttsProvider', e.target.value),
                    style: inputStyle,
                  },
                  h('option', { value: 'fish-audio' }, 'Fish Audio'),
                  h('option', { value: 'openai-compat' }, 'OpenAI 兼容流式 TTS'),
                  h('option', { value: 'browser-native' }, '浏览器本地语音'),
                ),
              ),
              h(
                'label',
                { style: labelStyle },
                '字幕与界面回复语言（subtitleLanguage）',
                h(
                  'select',
                  {
                    value: form.subtitleLanguage || 'auto',
                    onChange: (e) => updateField('subtitleLanguage', e.target.value),
                    style: inputStyle,
                  },
                  h('option', { value: 'auto' }, '自动跟随用户（auto）'),
                  h('option', { value: 'zh' }, '简体中文（zh）'),
                  h('option', { value: 'ja' }, '日语（ja）'),
                  h('option', { value: 'en' }, '英语（en）'),
                  h('option', { value: 'zh-mixed' }, '中英混排（zh-mixed）'),
                  h('option', { value: 'bilingual-zh-ja' }, '中日双语对照（bilingual-zh-ja）'),
                ),
              ),
              h(
                'label',
                { style: labelStyle },
                '语音发音语言（speechLanguage，跨语种时自动启用单次流式双轨并发输出）',
                h(
                  'select',
                  {
                    value: form.speechLanguage || 'follow-subtitle',
                    onChange: (e) => updateField('speechLanguage', e.target.value),
                    style: inputStyle,
                  },
                  h('option', { value: 'follow-subtitle' }, '跟随字幕语言（同语种单轨零开销）'),
                  h('option', { value: 'zh' }, '中文发音（zh）'),
                  h('option', { value: 'ja' }, '日语发音（ja，支持中文字幕+日语配音）'),
                  h('option', { value: 'en' }, '英语发音（en）'),
                ),
              ),
              h(
                'label',
                { style: labelStyle },
                '默认声线 ID（Fish Audio reference_id / 通用回退）',
                h('input', {
                  type: 'text',
                  value: form.ttsVoice || '',
                  onChange: (e) => updateField('ttsVoice', e.target.value),
                  placeholder: '例如 4c0b21b2ddb247d8ba45a1c1e84afe64',
                  style: inputStyle,
                }),
              ),
              h(
                'label',
                { style: labelStyle },
                '中文专用声线 ID（可选；纯日语克隆音色读中日共用汉字易漂移，建议在此填入中文/双语参考音色）',
                h('input', {
                  type: 'text',
                  value: form.ttsVoiceZh || '',
                  onChange: (e) => updateField('ttsVoiceZh', e.target.value),
                  placeholder: '留空则回退默认声线 ID',
                  style: inputStyle,
                }),
              ),
              h(
                'label',
                { style: labelStyle },
                '日语 / 英语专用声线 ID（可选，留空回退默认声线）',
                h(
                  'div',
                  { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' } },
                  h('input', {
                    type: 'text',
                    value: form.ttsVoiceJa || '',
                    onChange: (e) => updateField('ttsVoiceJa', e.target.value),
                    placeholder: '日语声线 ID (ttsVoiceJa)',
                    style: inputStyle,
                  }),
                  h('input', {
                    type: 'text',
                    value: form.ttsVoiceEn || '',
                    onChange: (e) => updateField('ttsVoiceEn', e.target.value),
                    placeholder: '英语声线 ID (ttsVoiceEn)',
                    style: inputStyle,
                  }),
                ),
              ),
              h(
                'label',
                { style: labelStyle },
                '语音识别引擎（ASR，默认优先本机 RTX GPU Fun-ASR-Nano-2512）',
                h(
                  'select',
                  {
                    value: form.asrProvider || 'fun-asr-nano',
                    onChange: (e) => updateField('asrProvider', e.target.value),
                    style: inputStyle,
                  },
                  h('option', { value: 'fun-asr-nano' }, 'Fun-ASR-Nano-2512（本机 CUDA FP16 优先推荐）'),
                  h('option', { value: 'dsh-builtin-stt' }, 'DSH 内置语音输入（SenseVoiceSmall 回退）'),
                  h('option', { value: 'mossland' }, 'MossLand 云端流式 ASR（备选）'),
                  h('option', { value: 'local-faster-whisper' }, '本地 faster-whisper（离线备选）'),
                  h('option', { value: 'openai-compat' }, 'OpenAI 兼容 ASR'),
                ),
              ),
              form.asrProvider === 'mossland'
                ? h(
                    'label',
                    { style: labelStyle },
                    'MossLand ASR 模型',
                    h(
                      'select',
                      {
                        value: form.mosslandModel || 'moss-transcribe-diarize-flash-2026-09-02',
                        onChange: (e) => updateField('mosslandModel', e.target.value),
                        style: inputStyle,
                      },
                      h('option', { value: 'moss-transcribe-diarize-flash-2026-09-02' }, 'moss-transcribe-diarize-flash-2026-09-02（极速）'),
                      h('option', { value: 'moss-transcribe-diarize-pro' }, 'moss-transcribe-diarize-pro（高精度）'),
                    ),
                  )
                : null,
              h(
                'div',
                { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' } },
                h(
                  'label',
                  { style: labelStyle },
                  `摄像头识别帧率（${Number(form.cameraFps || 0.5).toFixed(2)} FPS · 热生效）`,
                  h(
                    'div',
                    { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
                    h(
                      'select',
                      {
                        value: [0.2, 0.5, 1, 2].includes(Number(form.cameraFps)) ? String(Number(form.cameraFps)) : 'custom',
                        onChange: (e) => {
                          if (e.target.value !== 'custom') updateField('cameraFps', Number(e.target.value))
                        },
                        style: { ...inputStyle, flex: 1 },
                      },
                      h('option', { value: '0.2' }, '0.2 FPS（每 5 秒）'),
                      h('option', { value: '0.5' }, '0.5 FPS（每 2 秒）'),
                      h('option', { value: '1' }, '1 FPS（每秒）'),
                      h('option', { value: '2' }, '2 FPS（每 0.5 秒）'),
                      h('option', { value: 'custom' }, '自定义'),
                    ),
                    h('input', {
                      type: 'number',
                      min: '0.1',
                      max: '5',
                      step: '0.1',
                      value: String(form.cameraFps ?? 0.5),
                      onChange: (e) => {
                        const v = Math.max(0.1, Math.min(5, Number(e.target.value) || 0.5))
                        updateField('cameraFps', Math.round(v * 100) / 100)
                      },
                      style: { ...inputStyle, width: '76px' },
                    }),
                  ),
                ),
                h(
                  'label',
                  { style: labelStyle },
                  `屏幕观察帧率（${Number(form.screenFps || 0.25).toFixed(2)} FPS · 热生效）`,
                  h(
                    'div',
                    { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
                    h(
                      'select',
                      {
                        value: [0.2, 0.25, 0.5, 1, 2].includes(Number(form.screenFps)) ? String(Number(form.screenFps)) : 'custom',
                        onChange: (e) => {
                          if (e.target.value !== 'custom') updateField('screenFps', Number(e.target.value))
                        },
                        style: { ...inputStyle, flex: 1 },
                      },
                      h('option', { value: '0.2' }, '0.2 FPS（每 5 秒）'),
                      h('option', { value: '0.25' }, '0.25 FPS（每 4 秒）'),
                      h('option', { value: '0.5' }, '0.5 FPS（每 2 秒）'),
                      h('option', { value: '1' }, '1 FPS（每秒）'),
                      h('option', { value: '2' }, '2 FPS（每 0.5 秒）'),
                      h('option', { value: 'custom' }, '自定义'),
                    ),
                    h('input', {
                      type: 'number',
                      min: '0.1',
                      max: '5',
                      step: '0.1',
                      value: String(form.screenFps ?? 0.25),
                      onChange: (e) => {
                        const v = Math.max(0.1, Math.min(5, Number(e.target.value) || 0.25))
                        updateField('screenFps', Math.round(v * 100) / 100)
                      },
                      style: { ...inputStyle, width: '76px' },
                    }),
                  ),
                ),
              ),
              h(
                'label',
                { style: labelStyle },
                '视觉观察画质路线（支持快巡视低延迟 + 按需高清细看自适应切换，热生效）',
                h(
                  'select',
                  {
                    value: form.visionQualityMode || 'auto',
                    onChange: (e) => updateField('visionQualityMode', e.target.value),
                    style: inputStyle,
                  },
                  h('option', { value: 'auto' }, '自适应（默认：快巡视 512px + 小字/模糊按需升级高清 1280px）'),
                  h('option', { value: 'fast' }, '极速巡视（始终 ~512px，最低延迟）'),
                  h('option', { value: 'high' }, '高清细看（始终 ~1280px，适合代码/小字/文档）'),
                ),
              ),
              h(
                'div',
                { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px' } },
                h(
                  'label',
                  { style: labelStyle },
                  `运动灵敏度 (${Number(form.visionMotionThreshold ?? 0.06).toFixed(2)})`,
                  h('input', {
                    type: 'number',
                    min: '0.02',
                    max: '0.3',
                    step: '0.01',
                    value: String(form.visionMotionThreshold ?? 0.06),
                    onChange: (e) => {
                      const v = Math.max(0.02, Math.min(0.3, Number(e.target.value) || 0.06))
                      updateField('visionMotionThreshold', Math.round(v * 100) / 100)
                    },
                    style: inputStyle,
                  }),
                ),
                h(
                  'label',
                  { style: labelStyle },
                  '盯梢保底巡检 (ms)',
                  h('input', {
                    type: 'number',
                    min: '500',
                    max: '10000',
                    step: '100',
                    value: String(form.visionWatchPatrolIntervalMs ?? 1500),
                    onChange: (e) => {
                      const v = Math.max(500, Math.min(10000, Math.round(Number(e.target.value) || 1500)))
                      updateField('visionWatchPatrolIntervalMs', v)
                    },
                    style: inputStyle,
                  }),
                ),
                h(
                  'label',
                  { style: labelStyle },
                  '空闲巡检间隔 (ms)',
                  h('input', {
                    type: 'number',
                    min: '3000',
                    max: '60000',
                    step: '1000',
                    value: String(form.visionIdlePatrolIntervalMs ?? 12000),
                    onChange: (e) => {
                      const v = Math.max(3000, Math.min(60000, Math.round(Number(e.target.value) || 12000)))
                      updateField('visionIdlePatrolIntervalMs', v)
                    },
                    style: inputStyle,
                  }),
                ),
              ),
              h(
                'label',
                { style: labelStyle },
                '上下文最大图片数（开启屏幕观察/视频通话时按 FIFO 保留的视觉帧预算；勾选无上限则 Amadeus 侧不截断）',
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
                  h('input', {
                    type: 'number',
                    min: '1',
                    max: '200',
                    disabled: Boolean(form.contextImagesUnlimited),
                    value: String(form.contextMaxImages || 10),
                    onChange: (e) => {
                      const n = Math.max(1, Math.min(200, Math.floor(Number(e.target.value) || 10)))
                      updateField('contextMaxImages', n)
                    },
                    style: { ...inputStyle, width: '110px', opacity: form.contextImagesUnlimited ? 0.5 : 1 },
                  }),
                  h(
                    'label',
                    { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', cursor: 'pointer' } },
                    h('input', {
                      type: 'checkbox',
                      checked: Boolean(form.contextImagesUnlimited),
                      onChange: (e) => updateField('contextImagesUnlimited', Boolean(e.target.checked)),
                    }),
                    '无上限（若上游模型接口限制过大请求体，系统将如实报错）',
                  ),
                ),
              ),
              h(
                'label',
                { style: labelStyle },
                `语速 (${Number(form.ttsSpeed || 1.0).toFixed(2)}x)`,
                h('input', {
                  type: 'range',
                  min: '0.6',
                  max: '1.6',
                  step: '0.05',
                  value: String(form.ttsSpeed || 1.0),
                  onChange: (e) => updateField('ttsSpeed', Number(e.target.value)),
                }),
              ),
              h(
                'label',
                { style: labelStyle },
                `VAD 灵敏度阈值 (${Number(form.vadThreshold || 0.045).toFixed(3)})`,
                h('input', {
                  type: 'range',
                  min: '0.015',
                  max: '0.2',
                  step: '0.005',
                  value: String(form.vadThreshold || 0.045),
                  onChange: (e) => updateField('vadThreshold', Number(e.target.value)),
                }),
              ),
            ),
            h(
              'div',
              { style: fieldBox },
              h('div', { style: { fontSize: '13px', fontWeight: 600 } }, '2. 主动搭话克制、免打扰与隐私投影'),
              h(
                'label',
                { style: labelStyle },
                '主动搭话克制档位',
                h(
                  'select',
                  {
                    value: form.proactiveRestraint || 'balanced',
                    onChange: (e) => updateField('proactiveRestraint', e.target.value),
                    style: inputStyle,
                  },
                  h('option', { value: 'quiet' }, '极度克制（仅高显著度事件）'),
                  h('option', { value: 'balanced' }, '克制平衡（默认）'),
                  h('option', { value: 'active' }, '积极互动'),
                ),
              ),
              h(
                'label',
                { style: { ...labelStyle, flexDirection: 'row', alignItems: 'center', gap: '8px' } },
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(form.doNotDisturb),
                  onChange: (e) => updateField('doNotDisturb', Boolean(e.target.checked)),
                }),
                '开启免打扰（仅高危审批检查点可轻触提示）',
              ),
              h(
                'label',
                { style: { ...labelStyle, flexDirection: 'row', alignItems: 'center', gap: '8px' } },
                h('input', {
                  type: 'checkbox',
                  checked: form.screenObserveEnabled !== false,
                  onChange: (e) => updateField('screenObserveEnabled', Boolean(e.target.checked)),
                }),
                '允许显式开启屏幕观察（原图字节永不进入全局工作空间）',
              ),
              h(
                'label',
                { style: labelStyle },
                '隐私投影边界',
                h(
                  'select',
                  {
                    value: form.privacyProjectionMode || 'strict-projection',
                    onChange: (e) => updateField('privacyProjectionMode', e.target.value),
                    style: inputStyle,
                  },
                  h('option', { value: 'strict-projection' }, '严格最小投影（对外隔离本地路径与凭据）'),
                  h('option', { value: 'local-workspace' }, '本地工作区协作投影'),
                ),
              ),
            ),
            h(
              'div',
              { style: fieldBox },
              h('div', { style: { fontSize: '13px', fontWeight: 600 } }, '3. 称呼与口语风格'),
              h(
                'label',
                { style: labelStyle },
                '称呼',
                h('input', {
                  type: 'text',
                  value: form.personaName || '',
                  onChange: (e) => updateField('personaName', e.target.value),
                  style: inputStyle,
                }),
              ),
              h(
                'label',
                { style: labelStyle },
                '语言组件角色提示词（支持完整不截断人设，留空则使用内置 Amadeus 完整提示词）',
                h('textarea', {
                  rows: 8,
                  value: form.personaStyle || '',
                  onChange: (e) => updateField('personaStyle', e.target.value),
                  style: { ...inputStyle, height: 'auto', padding: '8px 10px', lineHeight: 1.5, resize: 'vertical' },
                }),
              ),
              h(
                'label',
                { style: { ...labelStyle, flexDirection: 'row', alignItems: 'center', gap: '8px' } },
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(form.okabeMode),
                  onChange: (e) => updateField('okabeMode', e.target.checked),
                }),
                '启用冈部模式（可选模块 B，默认关闭）',
              ),
            ),
            h(
              'div',
              { style: fieldBox },
              h('div', { style: { fontSize: '13px', fontWeight: 600 } }, '4. 默认工作区与 DSH 原生权限档位'),
              h(
                'label',
                { style: labelStyle },
                'Amadeus 当前权限档位（复用老会话取双方较严交集，新建会话按新会话档位）',
                h(
                  'select',
                  {
                    value: form.amadeusPermissionPreset || '',
                    onChange: (e) => updateField('amadeusPermissionPreset', e.target.value),
                    style: inputStyle,
                  },
                  h('option', { value: '' }, '跟随 DSH 默认权限档位'),
                  ...(permOptions.length > 0
                    ? permOptions
                    : [
                        { value: 'read-only', name: '只读' },
                        { value: 'workspace-write', name: '工作区写入' },
                        { value: 'danger-full-access', name: '完全访问' },
                      ]
                  ).map((o) => {
                    const zhMap = {
                      'read-only': '只读',
                      'workspace-write': '工作区写入',
                      auto: '自动',
                      'danger-full-access': '完全访问',
                      custom: '自定义',
                    }
                    return h('option', { key: o.value, value: o.value }, zhMap[o.value] || o.name || o.value)
                  }),
                ),
              ),
              h(
                'label',
                { style: labelStyle },
                '默认工作区（持久化，重启后自动恢复）',
                h(
                  'select',
                  {
                    value: form.defaultWorkspaceId || '',
                    onChange: (e) => updateField('defaultWorkspaceId', e.target.value),
                    style: inputStyle,
                  },
                  h('option', { value: '' }, '未指定（按对话上下文自动选择）'),
                  ...workspaces.map((w) => h('option', { key: w.id, value: w.id }, `${w.title} (${w.path})`)),
                ),
              ),
              workspaces.length > 0
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                    h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #475569)' } }, '允许调度的工作区范围（不勾则允许全部已挂载工作区）'),
                    ...workspaces.map((w) => {
                      const list = Array.isArray(form.allowedWorkspaceIds) ? form.allowedWorkspaceIds : []
                      const checked = list.includes(w.id)
                      return h(
                        'label',
                        { key: w.id, style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px' } },
                        h('input', {
                          type: 'checkbox',
                          checked,
                          onChange: (e) => {
                            const next = e.target.checked
                              ? [...new Set([...list, w.id])]
                              : list.filter((x) => x !== w.id)
                            updateField('allowedWorkspaceIds', next)
                          },
                        }),
                        w.title,
                      )
                    }),
                  )
                : null,
            ),
          )
        }

        /* Form 1: Plan B′ Independent Subject Workbench (`f-studio`) -> DSH native `main` slot + `sidebar.panellist`.
         * Zero cross-panel `rightbar.session` / `conversation.*` mirror child declarations (D5). */
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, AmadeusMainPanel))
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 12,
              label: () => 'Amadeus',
            },
            AmadeusNavIcon,
          ),
        )

        /* Form 2 (`amadeus-sidebar`, `amadeus-topology`, `amadeus-cua`, `amadeus-reports`, `amadeus-timeline`):
         * Official DSH two-stage Right-Sidebar registration at apply() top-level (NOT inside outer ctx.effect):
         * - Stage 1: ctx.sidebarRightTabs.register(def) with aligned id === kind + guide entries + explicit diagnostic logs (zero silent catch).
         * - Stage 2: sidebar.right.pane.tab & sidebar.right.pane.tab.title registered with key === def.id. */
        const AmadeusSidebarTabTitle = () => h('span', null, 'Amadeus')
        const AmadeusTopologyTabTitle = () => h('span', null, '拓扑画布')
        const AmadeusCuaTabTitle = () => h('span', null, 'CUA 监控')
        const AmadeusReportsTabTitle = () => h('span', null, '完成报告')
        const AmadeusTimelineTabTitle = () => h('span', null, 'Amadeus 时间线')
        const SIDEBAR_RIGHT_TAB_DEFS = [
          {
            id: 'amadeus-sidebar',
            kind: 'amadeus-sidebar',
            priority: 'extension',
            title: () => 'Amadeus',
            icon: AmadeusNavIcon,
            component: AmadeusSidebarPanel,
            guide: [
              {
                id: 'amadeus-sidebar',
                order: 120,
                title: () => 'Amadeus 伴随面板',
                description: () => '在任意 DSH 会话右侧保持 Amadeus 伴随交互与语音状态',
                icon: AmadeusNavIcon,
              },
            ],
          },
          {
            id: 'amadeus-topology',
            kind: 'amadeus-topology',
            priority: 'extension',
            title: () => '拓扑画布',
            icon: AmadeusNavIcon,
            component: AmadeusTopologyFocusPanel,
            guide: [
              {
                id: 'amadeus-topology',
                order: 121,
                title: () => 'Amadeus 拓扑与焦点',
                description: () => 'ComfyUI 风格动态拓扑画布、实时边流量、Focus Viewport 与急停控制',
                icon: AmadeusNavIcon,
              },
            ],
          },
          {
            id: 'amadeus-cua',
            kind: 'amadeus-cua',
            priority: 'extension',
            title: () => 'CUA 监控',
            icon: AmadeusNavIcon,
            component: AmadeusCuaViewportPanel,
            guide: [
              {
                id: 'amadeus-cua',
                order: 122,
                title: () => 'Amadeus CUA 并行监控',
                description: () => '多 Worker 电脑操作同步视窗与保安监控式自动轮播（异常/审批自动置顶）',
                icon: AmadeusNavIcon,
              },
            ],
          },
          {
            id: 'amadeus-reports',
            kind: 'amadeus-reports',
            priority: 'extension',
            title: () => '完成报告',
            icon: AmadeusNavIcon,
            component: AmadeusReportsPanel,
            guide: [
              {
                id: 'amadeus-reports',
                order: 123,
                title: () => 'Amadeus 完成报告',
                description: () => '查看长程任务与并行 Worker 结构化完成报告及可点击溯源链接',
                icon: AmadeusNavIcon,
              },
            ],
          },
          {
            id: 'amadeus-timeline',
            kind: 'amadeus-timeline',
            priority: 'extension',
            title: () => 'Amadeus 时间线',
            icon: AmadeusNavIcon,
            component: AmadeusTimelinePanelGuarded,
            guide: [
              {
                id: 'amadeus-timeline',
                order: 124,
                title: () => 'Amadeus 时间线',
                description: () => '复用 DSH 原生时间线视图查看任务步骤与会话进展',
                icon: AmadeusNavIcon,
              },
            ],
          },
        ]

        let sidebarRightTabsRegistered = false
        const registerAllSidebarRightTabs = (ownerCtx, tabsSvc) => {
          if (sidebarRightTabsRegistered) return
          if (!tabsSvc || typeof tabsSvc.register !== 'function') {
            console.warn('[Amadeus][sidebarRightTabs] service unavailable; skipped Stage 1 registration')
            return
          }
          sidebarRightTabsRegistered = true
          const hostCtx = ownerCtx && typeof ownerCtx.effect === 'function' ? ownerCtx : ctx
          for (const def of SIDEBAR_RIGHT_TAB_DEFS) {
            const registerOne = () => {
              const disp = tabsSvc.register(def)
              console.info('[Amadeus][sidebarRightTabs] registered Stage 1 tab:', def.id, 'kind=', def.kind)
              return typeof disp === 'function' ? disp : undefined
            }
            if (hostCtx && typeof hostCtx.effect === 'function') {
              hostCtx.effect(registerOne, `amadeus.sidebarRightTabs.${def.id}`)
            } else {
              registerOne()
            }
          }
        }
        if (typeof ctx.inject === 'function') {
          ctx.inject(['sidebarRightTabs'], (child) => {
            const svc = child.sidebarRightTabs || (typeof child.get === 'function' ? child.get('sidebarRightTabs') : null)
            registerAllSidebarRightTabs(child, svc)
          })
        }
        if (!sidebarRightTabsRegistered) {
          const immediateRightTabs = getService('sidebarRightTabs')
          if (immediateRightTabs) {
            registerAllSidebarRightTabs(ctx, immediateRightTabs)
          } else {
            console.info('[Amadeus][sidebarRightTabs] waiting for Cordis inject(sidebarRightTabs)')
          }
        }

        ctx.slots.inject('sidebar.right.pane.tab', () => {
          const d1 = ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'amadeus-sidebar' }, AmadeusSidebarPanel)
          const d2 = ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'amadeus-topology' }, AmadeusTopologyFocusPanel)
          const d3 = ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'amadeus-cua' }, AmadeusCuaViewportPanel)
          const d4 = ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'amadeus-reports' }, AmadeusReportsPanel)
          const d5 = ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'amadeus-timeline' }, AmadeusTimelinePanelGuarded)
          console.info('[Amadeus][sidebarRightTabs] registered Stage 2 pane.tab slots: amadeus-sidebar, amadeus-topology, amadeus-cua, amadeus-reports, amadeus-timeline')
          return () => {
            if (typeof d1 === 'function') d1()
            if (typeof d2 === 'function') d2()
            if (typeof d3 === 'function') d3()
            if (typeof d4 === 'function') d4()
            if (typeof d5 === 'function') d5()
          }
        })
        ctx.slots.inject('sidebar.right.pane.tab.title', () => {
          const t1 = ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: 'amadeus-sidebar' }, AmadeusSidebarTabTitle)
          const t2 = ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: 'amadeus-topology' }, AmadeusTopologyTabTitle)
          const t3 = ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: 'amadeus-cua' }, AmadeusCuaTabTitle)
          const t4 = ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: 'amadeus-reports' }, AmadeusReportsTabTitle)
          const t5 = ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: 'amadeus-timeline' }, AmadeusTimelineTabTitle)
          console.info('[Amadeus][sidebarRightTabs] registered Stage 2 pane.tab.title slots: amadeus-sidebar, amadeus-topology, amadeus-cua, amadeus-reports, amadeus-timeline')
          return () => {
            if (typeof t1 === 'function') t1()
            if (typeof t2 === 'function') t2()
            if (typeof t3 === 'function') t3()
            if (typeof t4 === 'function') t4()
            if (typeof t5 === 'function') t5()
          }
        })

        /* Form 3: Ambient Floating Capsule (`f-ambient` / `#cap`) -> DSH native `shell.overlay` */
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'amadeus-ambient-capsule',
              order: 20,
            },
            AmadeusAmbientOverlay,
          ),
        )

        /* Native DSH Settings (`settings.section` + `plugins.bundle.config`) */
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'amadeus',
              order: 45,
              label: () => 'Amadeus',
            },
            AmadeusSettingsSection,
          ),
        )
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            {
              name: 'plugins.bundle.config',
              id: '@local/amadeus-live-studio',
              order: 10,
            },
            AmadeusSettingsSection,
          ),
        )
      },
      __amadeusM2G2Helpers: {
        AmadeusErrorBoundary,
        AmadeusPlanBPrimeWorkbench,
        resolvePlanBPrimeAttentionState,
        resolvePlanBPrimeOpenSession,
        resolveSpotlightTargetSessionId,
        computeComfyBezierPath,
        formatSessionReferenceMention,
        extractDropReferences,
        parseInputTriggerQuery,
        formatQuotedMessage,
        AMADEUS_SLASH_COMMANDS,
      },
    }
  },
})
