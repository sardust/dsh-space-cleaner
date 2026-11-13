/**
 * Space cleaner — client half.
 *
 * Renders one Settings section with two lists over the Host face in index.js:
 * stored Sessions (log + derived cache + rewind snapshots) and the files of a
 * registered workspace. Every destructive action asks for an inline
 * confirmation and reports what the Host actually removed.
 *
 * The plugin never requires a Harness Client package: React comes from the
 * browser module table, the section owns its markup and its `sc-` prefixed
 * styles, and the colors are `--dsw-alias-*` theme tokens.
 */
window.__ModuleLoader__.load({
  id: 'dsh-space-cleaner',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const NS = 'spaceCleaner'
    const API = '/space-cleaner/api'

    const EN = {
      sectionLabel: 'Space cleaner',
      title: 'Space cleaner',
      subtitle: 'Delete what DSH keeps on disk. Deletions are permanent — nothing goes to the recycle bin.',
      tabSessions: 'Sessions',
      tabFiles: 'Workspace files',
      sessionsHint: 'A Session keeps its log, derived cache and rewind snapshots after it is archived. Deleting frees all of them.',
      filesHint: 'Files are removed from the workspace directory directly.',
      sessionsTotal: 'Sessions: {n} · {size}',
      filesTotal: 'Workspaces: {n} · {size}',
      archivedBadge: 'archived',
      pinnedBadge: 'pinned',
      inUseBadge: 'in use',
      missingBadge: 'missing',
      untitled: '(untitled)',
      deleteOne: 'Delete',
      deleteSelected: 'Delete selected ({n})',
      selectedSessions: 'Selected {n} session(s).',
      selectedFiles: 'Selected {n} item(s).',
      refresh: 'Refresh',
      close: 'Close',
      loading: 'Loading…',
      confirmSessions: 'Permanently delete {n} session(s), freeing {size}? This cannot be undone.',
      confirmFiles: 'Permanently delete {n} item(s), freeing {size}? This cannot be undone.',
      confirm: 'Delete permanently',
      cancel: 'Cancel',
      browse: 'Browse',
      biggest: 'Largest files',
      up: 'Up one level',
      root: 'Workspace root',
      empty: 'Nothing to show.',
      emptySessions: 'No stored sessions.',
      reclaimed: 'Reclaimed {size}.',
      keptInUse: 'Skipped {n} session(s) in use.',
      workspace: 'Workspace',
      name: 'Name',
      size: 'Size',
      selectAll: 'Select all',
      clearSelection: 'Clear selection',
    }

    const ZH = {
      sectionLabel: '空间清理',
      title: '空间清理',
      subtitle: '删除 DSH 留在磁盘上的数据。删除不可撤销，不进回收站。',
      tabSessions: '会话',
      tabFiles: '工作区文件',
      sessionsHint: '会话即使被归档，日志、派生缓存和回滚快照仍占空间；删除会一并清掉。',
      filesHint: '文件会直接从工作区目录中删除。',
      sessionsTotal: '会话：{n} 个 · {size}',
      filesTotal: '工作区：{n} 个 · {size}',
      archivedBadge: '已归档',
      pinnedBadge: '已置顶',
      inUseBadge: '使用中',
      missingBadge: '已丢失',
      untitled: '（无标题）',
      deleteOne: '删除',
      deleteSelected: '删除所选（{n}）',
      selectedSessions: '已选 {n} 个会话。',
      selectedFiles: '已选 {n} 项。',
      refresh: '刷新',
      close: '关闭',
      loading: '加载中…',
      confirmSessions: '将永久删除 {n} 个会话，释放 {size}。此操作不可撤销。',
      confirmFiles: '将永久删除 {n} 项，释放 {size}。此操作不可撤销。',
      confirm: '永久删除',
      cancel: '取消',
      browse: '浏览',
      biggest: '最大文件',
      up: '上一级',
      root: '工作区根目录',
      empty: '没有可显示的内容。',
      emptySessions: '没有已存储的会话。',
      reclaimed: '已释放 {size}。',
      keptInUse: '跳过 {n} 个正在使用中的会话。',
      workspace: '工作区',
      name: '名称',
      size: '大小',
      selectAll: '全选',
      clearSelection: '取消全选',
    }

    const DICTS = { en: EN, zh: ZH }

    function pick(lang) {
      return DICTS[String(lang ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en']
    }

    function format(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (_match, key) =>
        Object.hasOwn(values, key) ? String(values[key]) : `{${key}}`)
    }

    function formatBytes(bytes) {
      const value = Number(bytes)
      if (!Number.isFinite(value) || value <= 0) return '0 B'
      const units = ['B', 'KB', 'MB', 'GB', 'TB']
      let scaled = value
      let unit = 0
      while (scaled >= 1024 && unit < units.length - 1) {
        scaled /= 1024
        unit += 1
      }
      const text = unit === 0 ? String(Math.round(scaled)) : scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1)
      return `${text} ${units[unit]}`
    }

    function formatDate(timestamp) {
      if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
      try {
        return new Date(timestamp).toLocaleString()
      } catch {
        return ''
      }
    }

    async function call(method, body) {
      const response = await fetch(`${API}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      let payload
      try {
        payload = await response.json()
      } catch {
        payload = undefined
      }
      if (payload === undefined || payload === null || typeof payload !== 'object') {
        throw new Error(`HTTP ${response.status}`)
      }
      if (payload.ok !== true) {
        const message = payload.error && payload.error.message ? payload.error.message : `HTTP ${response.status}`
        throw new Error(message)
      }
      return payload.value
    }

    const STYLE = `
.sc-root { display: flex; flex-direction: column; gap: 14px; padding: 2px 0 28px; color: var(--dsw-alias-label-primary); font-size: 13px; }
.sc-head { display: flex; align-items: flex-start; gap: 12px; }
.sc-head-text { display: flex; flex-direction: column; gap: 4px; flex: 1; min-width: 0; }
.sc-title { font-size: 16px; font-weight: 600; line-height: 1.3; }
.sc-sub { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.5; }
.sc-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sc-tabs { display: inline-flex; gap: 4px; padding: 3px; border-radius: 10px; background: var(--dsw-alias-bg-layer-2); }
.sc-tab { appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; padding: 5px 10px; border-radius: 8px; cursor: pointer; }
.sc-tab[data-active="true"] { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-shadow-lv2); }
.sc-btn { appearance: none; font: inherit; font-size: 12px; line-height: 1; padding: 7px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); cursor: pointer; }
.sc-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.sc-btn:disabled { opacity: .45; cursor: default; }
.sc-btn[data-variant="danger"] { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.sc-btn[data-variant="ghost"] { border-color: transparent; background: transparent; color: var(--dsw-alias-label-tertiary); }
.sc-hint { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.5; }
.sc-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
.sc-row { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto auto; align-items: center; gap: 10px; padding: 9px 12px; border-top: 1px solid var(--dsw-alias-border-l1); }
.sc-row:first-child { border-top: 0; }
.sc-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.sc-row[data-clickable="true"] { cursor: pointer; }
.sc-check { margin: 0; accent-color: var(--dsw-alias-brand-primary); }
.sc-name { display: flex; align-items: center; gap: 6px; min-width: 0; }
.sc-name-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-meta { color: var(--dsw-alias-label-tertiary); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-size { color: var(--dsw-alias-label-tertiary); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.sc-badges { display: inline-flex; gap: 4px; flex: none; }
.sc-badge { font-size: 10px; line-height: 1; padding: 3px 6px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.sc-badge[data-kind="warn"] { color: var(--dsw-alias-state-warn-primary); border-color: var(--dsw-alias-state-warn-primary); }
.sc-badge[data-kind="muted"] { color: var(--dsw-alias-label-tertiary); }
.sc-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); }
.sc-bar[data-tone="danger"] { border-color: var(--dsw-alias-state-error-primary); }
.sc-bar-text { flex: 1; min-width: 200px; line-height: 1.5; }
.sc-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.sc-ok { color: var(--dsw-alias-state-success-primary); font-size: 12px; }
.sc-crumbs { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.sc-crumb { appearance: none; border: 0; background: transparent; font: inherit; color: inherit; padding: 2px 4px; border-radius: 6px; cursor: pointer; }
.sc-crumb:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.sc-crumb[data-current="true"] { color: var(--dsw-alias-label-primary); font-weight: 600; cursor: default; }
.sc-select { font: inherit; font-size: 12px; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); max-width: 320px; }
.sc-empty { padding: 22px 12px; text-align: center; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.sc-icon { flex: none; width: 14px; height: 14px; opacity: .7; }
`

    function tFor(ctx, lang) {
      const dict = pick(lang)
      return (key, values) => {
        let text
        try {
          const looked = ctx.locale && typeof ctx.locale.lookup === 'function' ? ctx.locale.lookup(NS, key) : undefined
          if (typeof looked === 'string' && looked !== '') text = looked
        } catch {
          text = undefined
        }
        if (text === undefined) text = Object.hasOwn(dict, key) ? dict[key] : key
        return values === undefined ? text : format(text, values)
      }
    }

    /** Navigation glyph for the settings row; the shell passes { size, active }. */
    function SpaceCleanerIcon(props) {
      const size = props && Number.isFinite(props.size) ? props.size : 16
      const shared = {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }
      return h('svg', shared,
        h('path', { d: 'M4 7h16' }),
        h('path', { d: 'M9.5 7V5.2c0-.7.5-1.2 1.2-1.2h2.6c.7 0 1.2.5 1.2 1.2V7' }),
        h('path', { d: 'M6.2 7l.9 11.4c.1 1.1 1 1.9 2.1 1.9h5.6c1.1 0 2-.8 2.1-1.9L17.8 7' }),
        h('path', { d: 'M10.2 11v5.4' }),
        h('path', { d: 'M13.8 11v5.4' }),
      )
    }

    function createSection(ctx) {
      return function SpaceCleanerSection() {
        const [lang, setLang] = useState(() => {
          try {
            return ctx.locale.getSnapshot().active
          } catch {
            return 'en'
          }
        })
        useEffect(() => {
          let unsubscribe
          try {
            unsubscribe = ctx.locale.subscribe(() => setLang(ctx.locale.getSnapshot().active))
          } catch {
            unsubscribe = undefined
          }
          return () => {
            if (typeof unsubscribe === 'function') unsubscribe()
          }
        }, [])

        const t = tFor(ctx, lang)
        const [tab, setTab] = useState('sessions')
        const [data, setData] = useState(null)
        const [error, setError] = useState('')
        const [notice, setNotice] = useState('')
        const [busy, setBusy] = useState(false)
        const [confirm, setConfirm] = useState(null)
        const [selected, setSelected] = useState(() => new Set())
        const [archivedOnly, setArchivedOnly] = useState(false)
        const [rootId, setRootId] = useState(null)
        const [dir, setDir] = useState('.')
        const [mode, setMode] = useState('browse')
        const [listing, setListing] = useState(null)
        const [largest, setLargest] = useState(null)
        const [reloadToken, setReloadToken] = useState(0)

        const load = useCallback(async () => {
          setBusy(true)
          setError('')
          try {
            const value = await call('overview')
            setData(value)
            setRootId((previous) => {
              if (previous !== null && value.roots.some((root) => root.id === previous)) return previous
              return value.roots.length > 0 ? value.roots[0].id : null
            })
          } catch (failure) {
            setError(String(failure && failure.message ? failure.message : failure))
          } finally {
            setBusy(false)
          }
        }, [])

        useEffect(() => {
          void load()
        }, [load])

        useEffect(() => {
          if (tab !== 'files' || rootId === null) return undefined
          let alive = true
          const run = async () => {
            try {
              if (mode === 'browse') {
                const value = await call('files.list', { workspaceId: rootId, dir })
                if (alive) setListing(value)
              } else {
                const value = await call('files.top', { workspaceId: rootId, limit: 60 })
                if (alive) setLargest(value)
              }
            } catch (failure) {
              if (alive) setError(String(failure && failure.message ? failure.message : failure))
            }
          }
          void run()
          return () => {
            alive = false
          }
        }, [tab, rootId, dir, mode, reloadToken])

        const toggle = (key) => {
          setSelected((previous) => {
            const next = new Set(previous)
            if (next.has(key)) next.delete(key)
            else next.add(key)
            return next
          })
        }

        const clearSelection = () => setSelected(new Set())

        const sessions = data === null ? [] : data.sessions.filter((row) => row.exists)
        const visibleSessions = archivedOnly ? sessions.filter((row) => row.archived) : sessions
        const totals = data === null ? { sessionBytes: 0, sessionCount: 0, workspaceBytes: 0 } : data.totals

        const startSessionDelete = (ids) => {
          const chosen = new Set(ids)
          const size = sessions.filter((row) => chosen.has(row.id)).reduce((sum, row) => sum + row.sizeBytes, 0)
          setConfirm({
            tone: 'danger',
            text: t('confirmSessions', { n: chosen.size, size: formatBytes(size) }),
            run: async () => {
              setBusy(true)
              setError('')
              try {
                const result = await call('sessions.delete', { sessionIds: [...chosen] })
                const skipped = Array.isArray(result.results) ? result.results.filter((row) => !row.deleted && row.reason === 'in-use').length : 0
                setNotice(t('reclaimed', { size: formatBytes(result.freedBytes) }) + (skipped > 0 ? ` ${t('keptInUse', { n: skipped })}` : ''))
                clearSelection()
                await load()
              } catch (failure) {
                setError(String(failure && failure.message ? failure.message : failure))
              } finally {
                setBusy(false)
                setConfirm(null)
              }
            },
          })
        }

        const startFileDelete = (relPaths) => {
          const rows = mode === 'browse'
            ? (listing === null ? [] : listing.entries)
            : (largest === null ? [] : largest.entries)
          const chosen = new Set(relPaths)
          const size = rows.filter((row) => chosen.has(row.relPath)).reduce((sum, row) => sum + row.sizeBytes, 0)
          setConfirm({
            tone: 'danger',
            text: t('confirmFiles', { n: chosen.size, size: formatBytes(size) }),
            run: async () => {
              setBusy(true)
              setError('')
              try {
                const result = await call('files.delete', { workspaceId: rootId, paths: [...chosen] })
                setNotice(t('reclaimed', { size: formatBytes(result.freedBytes) }))
                clearSelection()
                setReloadToken((token) => token + 1)
                await load()
              } catch (failure) {
                setError(String(failure && failure.message ? failure.message : failure))
              } finally {
                setBusy(false)
                setConfirm(null)
              }
            },
          })
        }

        const rows = mode === 'browse'
          ? (listing === null ? [] : listing.entries)
          : (largest === null ? [] : largest.entries)
        const relDir = listing === null ? '.' : listing.relDir
        const currentRoot = data === null ? undefined : data.roots.find((root) => root.id === rootId)
        const visibleKeys = tab === 'sessions' ? visibleSessions.map((row) => row.id) : rows.map((row) => row.relPath)
        const allSelected = visibleKeys.length > 0 && visibleKeys.every((key) => selected.has(key))
        const toggleAll = () => setSelected(allSelected ? new Set() : new Set(visibleKeys))

        const header = h('div', { className: 'sc-head' },
          h('div', { className: 'sc-head-text' },
            h('div', { className: 'sc-title' }, t('title')),
            h('div', { className: 'sc-sub' }, t('subtitle')),
          ),
          h('button', { className: 'sc-btn', onClick: () => void load(), disabled: busy }, t('refresh')),
        )

        const tabs = h('div', { className: 'sc-toolbar' },
          h('div', { className: 'sc-tabs' },
            h('button', { className: 'sc-tab', 'data-active': String(tab === 'sessions'), onClick: () => { setTab('sessions'); clearSelection() } },
              `${t('tabSessions')} · ${formatBytes(totals.sessionBytes)}`),
            h('button', { className: 'sc-tab', 'data-active': String(tab === 'files'), onClick: () => { setTab('files'); clearSelection() } },
              `${t('tabFiles')} · ${formatBytes(totals.workspaceBytes)}`),
          ),
          tab === 'sessions'
            ? h('label', { className: 'sc-hint', style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                h('input', { type: 'checkbox', className: 'sc-check', checked: archivedOnly, onChange: (event) => setArchivedOnly(event.target.checked) }),
                t('archivedBadge'))
            : null,
          h('button', { className: 'sc-btn', 'data-variant': 'ghost', onClick: toggleAll, disabled: visibleKeys.length === 0 },
            allSelected ? t('clearSelection') : t('selectAll')),
        )

        const confirmBar = confirm === null ? null : h('div', { className: 'sc-bar', 'data-tone': confirm.tone },
          h('div', { className: 'sc-bar-text' }, confirm.text),
          h('button', { className: 'sc-btn', 'data-variant': 'danger', disabled: busy, onClick: () => void confirm.run() }, t('confirm')),
          h('button', { className: 'sc-btn', 'data-variant': 'ghost', disabled: busy, onClick: () => setConfirm(null) }, t('cancel')),
        )

        const feedback = h('div', null,
          error === '' ? null : h('div', { className: 'sc-error' }, error),
          notice === '' ? null : h('div', { className: 'sc-ok' }, notice),
        )

        let body
        if (tab === 'sessions') {
          const selectedIds = [...selected].filter((id) => visibleSessions.some((row) => row.id === id))
          body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('div', { className: 'sc-hint' }, t('sessionsHint')),
            selectedIds.length === 0 ? null : h('div', { className: 'sc-bar' },
              h('div', { className: 'sc-bar-text' }, t('selectedSessions', { n: selectedIds.length })),
              h('button', { className: 'sc-btn', 'data-variant': 'danger', disabled: busy, onClick: () => startSessionDelete(selectedIds) },
                t('deleteSelected', { n: selectedIds.length })),
              h('button', { className: 'sc-btn', 'data-variant': 'ghost', onClick: clearSelection }, t('cancel')),
            ),
            h('div', { className: 'sc-card' },
              visibleSessions.length === 0
                ? h('div', { className: 'sc-empty' }, t('emptySessions'))
                : visibleSessions.map((row) => {
                    const badges = []
                    if (row.archived) badges.push(h('span', { key: 'a', className: 'sc-badge', 'data-kind': 'warn' }, t('archivedBadge')))
                    if (row.pinned) badges.push(h('span', { key: 'p', className: 'sc-badge' }, t('pinnedBadge')))
                    if (row.origin === 'subagent') badges.push(h('span', { key: 's', className: 'sc-badge', 'data-kind': 'muted' }, 'subagent'))
                    const title = row.title !== '' ? row.title : `${t('untitled')} ${row.id.slice(-8)}`
                    return h('div', { key: row.id, className: 'sc-row' },
                      h('input', { type: 'checkbox', className: 'sc-check', checked: selected.has(row.id), onChange: () => toggle(row.id) }),
                      h('div', { style: { minWidth: 0 } },
                        h('div', { className: 'sc-name' },
                          h('span', { className: 'sc-name-text', title: row.id }, title),
                          h('span', { className: 'sc-badges' }, ...badges),
                        ),
                        h('div', { className: 'sc-meta', title: row.cwd },
                          [formatDate(row.createdAt), row.cwd].filter((part) => part !== '').join(' · ')),
                      ),
                      h('div', { className: 'sc-size' }, formatBytes(row.sizeBytes)),
                      h('button', { className: 'sc-btn', 'data-variant': 'ghost', disabled: busy, onClick: () => startSessionDelete([row.id]) }, t('deleteOne')),
                    )
                  }),
            ),
          )
        } else {
          const selectedPaths = [...selected].filter((key) => rows.some((row) => row.relPath === key))
          const crumbs = []
          crumbs.push(h('button', { key: 'root', className: 'sc-crumb', 'data-current': String(relDir === '.'), onClick: () => { if (relDir !== '.') { setDir('.'); clearSelection() } } },
            currentRoot === undefined ? t('root') : currentRoot.title))
          if (relDir !== '.') {
            const parts = relDir.split('/')
            parts.forEach((part, index) => {
              const target = parts.slice(0, index + 1).join('/')
              crumbs.push(h('span', { key: `sep-${target}`, className: 'sc-hint' }, '/'))
              crumbs.push(h('button', {
                key: target,
                className: 'sc-crumb',
                'data-current': String(index === parts.length - 1),
                onClick: () => { if (index !== parts.length - 1) { setDir(target); clearSelection() } },
              }, part))
            })
          }
          body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('div', { className: 'sc-toolbar' },
              h('div', { className: 'sc-tabs' },
                h('button', { className: 'sc-tab', 'data-active': String(mode === 'browse'), onClick: () => { setMode('browse'); clearSelection() } }, t('browse')),
                h('button', { className: 'sc-tab', 'data-active': String(mode === 'biggest'), onClick: () => { setMode('biggest'); clearSelection() } }, t('biggest')),
              ),
              data !== null && data.roots.length > 1
                ? h('select', {
                    className: 'sc-select',
                    value: rootId ?? '',
                    onChange: (event) => { setRootId(event.target.value); setDir('.'); clearSelection() },
                  }, data.roots.map((root) => h('option', { key: root.id, value: root.id }, `${root.title} · ${formatBytes(root.sizeBytes)}`)))
                : null,
              mode === 'browse' && relDir !== '.'
                ? h('button', { className: 'sc-btn', onClick: () => { const parts = relDir.split('/'); setDir(parts.length <= 1 ? '.' : parts.slice(0, -1).join('/')); clearSelection() } }, t('up'))
                : null,
            ),
            h('div', { className: 'sc-hint' }, t('filesHint')),
            selectedPaths.length === 0 ? null : h('div', { className: 'sc-bar' },
              h('div', { className: 'sc-bar-text' }, t('selectedFiles', { n: selectedPaths.length })),
              h('button', { className: 'sc-btn', 'data-variant': 'danger', disabled: busy, onClick: () => startFileDelete(selectedPaths) },
                t('deleteSelected', { n: selectedPaths.length })),
              h('button', { className: 'sc-btn', 'data-variant': 'ghost', onClick: clearSelection }, t('cancel')),
            ),
            mode === 'browse' ? h('div', { className: 'sc-crumbs' }, ...crumbs) : null,
            h('div', { className: 'sc-card' },
              rows.length === 0
                ? h('div', { className: 'sc-empty' }, listing === null && largest === null ? t('loading') : t('empty'))
                : rows.map((row) => {
                    const isDir = mode === 'browse' && row.kind === 'dir'
                    return h('div', {
                      key: row.relPath,
                      className: 'sc-row',
                      'data-clickable': String(isDir),
                      onClick: isDir ? () => { setDir(row.relPath); clearSelection() } : undefined,
                    },
                      h('input', {
                        type: 'checkbox',
                        className: 'sc-check',
                        checked: selected.has(row.relPath),
                        onClick: (event) => event.stopPropagation(),
                        onChange: () => toggle(row.relPath),
                      }),
                      h('div', { className: 'sc-name', style: { minWidth: 0 } },
                        h('span', { className: 'sc-name-text', title: row.relPath }, isDir ? `${row.name}/` : row.name),
                      ),
                      h('div', { className: 'sc-size' }, formatBytes(row.sizeBytes)),
                      h('button', {
                        className: 'sc-btn',
                        'data-variant': 'ghost',
                        disabled: busy,
                        onClick: (event) => { event.stopPropagation(); startFileDelete([row.relPath]) },
                      }, t('deleteOne')),
                    )
                  }),
            ),
          )
        }

        return h('div', { className: 'sc-root' },
          h('style', null, STYLE),
          header,
          tabs,
          confirmBar,
          feedback,
          busy && data === null ? h('div', { className: 'sc-hint' }, t('loading')) : body,
        )
      }
    }

    function apply(ctx) {
      const disposers = []
      try {
        if (ctx.locale && typeof ctx.locale.register === 'function') {
          disposers.push(ctx.locale.register(NS, 'en', EN))
          disposers.push(ctx.locale.register(NS, 'zh', ZH))
        }
      } catch {
        /* the section falls back to its bundled dictionaries */
      }
      const label = () => {
        let lang = 'en'
        try {
          lang = ctx.locale.getSnapshot().active
        } catch {
          lang = 'en'
        }
        return pick(lang).sectionLabel
      }
      disposers.push(ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'space-cleaner',
        order: 55,
        label,
      }, createSection(ctx))))
      disposers.push(ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: 'space-cleaner',
        order: 55,
      }, SpaceCleanerIcon)))
      return () => {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {
            /* already gone */
          }
        }
      }
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
