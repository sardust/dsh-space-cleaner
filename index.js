/**
 * Space cleaner — reclaim the disk space DSH keeps outside the workspace.
 *
 * DSH ships "archive" but no "delete": an archived Session keeps every byte of
 * its log (`<dsh-home>/sessions/<encoded-cwd>/<session-id>/session.v4.jsonl.zstd`),
 * its derived cache and its rewind snapshots. This plugin owns the delete the
 * Host does not expose:
 *
 *   - Sessions: files first, then the durable registrations (workspace
 *     accounting, archive set, pin set) through the registry service.
 *   - Workspace files: any path inside a registered workspace root.
 *
 * One implementation, three faces (see references/user-actions.md):
 *   1. the functions below return a result or a reason for every item;
 *   2. `POST /space-cleaner/api/<method>` is the fenced HTTP face the Client
 *      half calls;
 *   3. the `space_cleaner` tool exposes the same methods to the model.
 */
import { promises as fsp, existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

/** Fenced route prefix. Every method is a POST under it. */
const ROUTE = '/space-cleaner/api'
const MAX_BODY_BYTES = 1 << 20
/** Caps a recursive size walk so a pathological tree cannot hang a request. */
const MAX_WALK_ENTRIES = 60000

export const inject = ['webServer', 'connection', 'workspaceRegistry', 'sessionPersistence', 'tools']

/** An error the HTTP face can translate into `{code, message}` + a status. */
class CleanupError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'CleanupError'
    this.code = code
    this.status = status
  }
}

function dshHome() {
  const profileDir = process.env.DSH_PROFILE_DIR
  if (profileDir !== undefined && profileDir !== '') return path.dirname(path.dirname(profileDir))
  return path.join(os.homedir(), '.dsh')
}

export function apply(ctx, config) {
  void config
  const home = dshHome()
  const sessionsRoot = path.join(home, 'sessions')
  const projCacheRoot = path.join(home, 'storages', 'session_projcache', 'sessions')
  const rewindRoot = path.join(home, 'rewind-snapshots')
  const registryFile = path.join(home, 'storages', 'workspace.json')

  // ---------------------------------------------------------------- utilities

  async function walkSize(dir) {
    let total = 0
    let seen = 0
    const stack = [dir]
    while (stack.length > 0) {
      const current = stack.pop()
      let entries
      try {
        entries = await fsp.readdir(current, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        seen += 1
        if (seen > MAX_WALK_ENTRIES) return total
        const full = path.join(current, entry.name)
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          stack.push(full)
          continue
        }
        if (!entry.isFile()) continue
        try {
          total += (await fsp.stat(full)).size
        } catch {
          /* vanished or locked: not part of the reclaimable total */
        }
      }
    }
    return total
  }

  function sizeSync(target) {
    try {
      return statSync(target).size
    } catch {
      return 0
    }
  }

  /** Lowercased, forward-slash spelling used for prefix comparisons. */
  function norm(p) {
    return path.resolve(p).replace(/\\/g, '/').toLowerCase()
  }

  function isInside(root, target) {
    const r = norm(root)
    const t = norm(target)
    return t === r || t.startsWith(r.endsWith('/') ? r : `${r}/`)
  }

  async function canonical(p) {
    try {
      return await fsp.realpath(p)
    } catch {
      return path.resolve(p)
    }
  }

  function workspaceRoots() {
    return ctx.workspaceRegistry.list().map((ws) => ({
      id: ws.id,
      title: ws.title,
      path: ws.path,
      sessionIds: [...ws.sessionIds],
    }))
  }

  /** Read-only peek at the registry file for the archive/pin sets: the
   *  registry service does not expose them, and guessing would mislabel rows. */
  function registrySets() {
    const empty = { archived: new Set(), pinned: new Set() }
    try {
      const parsed = JSON.parse(readFileSync(registryFile, 'utf8'))
      const global = parsed?.global ?? {}
      return {
        archived: new Set(Array.isArray(global.archivedSessionIds) ? global.archivedSessionIds : []),
        pinned: new Set(Array.isArray(global.pinnedSessionIds) ? global.pinnedSessionIds : []),
      }
    } catch {
      return empty
    }
  }

  // ------------------------------------------------------------------ sessions

  const SESSION_ID = /^(?:(?:session|import)-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

  function assertSessionId(id) {
    if (typeof id !== 'string' || !SESSION_ID.test(id)) {
      throw new CleanupError('bad-session-id', `not a Session id: ${String(id)}`)
    }
    return id
  }

  /** Every directory on disk that holds this Session log. The snapshot usually
   *  names the log file; the scan covers backends that do not report one. */
  async function sessionDirs(id) {
    const dirs = new Set()
    const snapshot = await ctx.sessionPersistence.stat(id).catch(() => undefined)
    const location = snapshot?.location?.path
    if (typeof location === 'string' && location !== '') {
      for (const candidate of [location, path.dirname(location)]) {
        if (path.basename(candidate) !== id) continue
        try {
          if (statSync(candidate).isDirectory()) dirs.add(candidate)
        } catch {
          /* gone */
        }
      }
    }
    let workspaces = []
    try {
      workspaces = await fsp.readdir(sessionsRoot, { withFileTypes: true })
    } catch {
      workspaces = []
    }
    for (const entry of workspaces) {
      if (!entry.isDirectory()) continue
      const candidate = path.join(sessionsRoot, entry.name, id)
      if (existsSync(candidate)) dirs.add(candidate)
    }
    return [...dirs]
  }

  /** Derived caches keyed by the Session id, spelled either verbatim or with
   *  the `session-`/`import-` prefix dropped. */
  function derivedPaths(id) {
    const bare = id.replace(/^(?:session|import)-/, '')
    const proj = new Set([path.join(projCacheRoot, `${id}.json`), path.join(projCacheRoot, `${bare}.json`)])
    const rewinds = new Set([path.join(rewindRoot, id), path.join(rewindRoot, bare)])
    return { proj: [...proj], rewinds: [...rewinds] }
  }

  function readSessionTitle(id) {
    const bare = id.replace(/^(?:session|import)-/, '')
    for (const candidate of [path.join(projCacheRoot, `${id}.json`), path.join(projCacheRoot, `${bare}.json`)]) {
      try {
        const parsed = JSON.parse(readFileSync(candidate, 'utf8'))
        const title = parsed?.record?.rows?.title?.val
        if (typeof title === 'string' && title.trim() !== '') return title.trim()
        if (title !== null && typeof title === 'object') {
          for (const key of ['text', 'title', 'value']) {
            if (typeof title[key] === 'string' && title[key].trim() !== '') return title[key].trim()
          }
        }
        const input = parsed?.record?.rows?.titleInput?.val?.first?.text
        if (typeof input === 'string' && input.trim() !== '') return input.trim().split('\n')[0].slice(0, 60)
      } catch {
        /* no cache for this Session */
      }
    }
    return ''
  }

  /** A Session is live when some handle owns write access — the Host's own
   *  agent loop, or another DSH process. Deleting a live log would be undone by
   *  its next flush, so the probe refuses instead. */
  async function sessionInUse(id) {
    try {
      const handle = await ctx.sessionPersistence.open(id, 'write')
      await handle.close()
      return false
    } catch (error) {
      const name = String(error?.name ?? '')
      const message = String(error?.message ?? '')
      if (/AlreadyOwned/i.test(name) || /already owned/i.test(message)) return true
      if (/NotFound/i.test(name) || /not found|does not exist/i.test(message)) return false
      throw error
    }
  }

  async function listSessions() {
    const snapshots = await ctx.sessionPersistence.list().catch(() => [])
    const roots = ctx.workspaceRegistry.list()
    const owner = new Map()
    for (const ws of roots) for (const id of ws.sessionIds) owner.set(String(id), ws.id)
    const sets = registrySets()
    const rows = []
    for (const snapshot of snapshots) {
      const id = String(snapshot.header.id)
      const dirs = await sessionDirs(id)
      const live = dirs.filter((dir) => existsSync(dir))
      let size = snapshot.sizeBytes
      if (typeof size !== 'number' || size <= 0) {
        size = 0
        for (const dir of live) size += await walkSize(dir)
      }
      rows.push({
        id,
        title: readSessionTitle(id),
        cwd: typeof snapshot.header.cwd === 'string' ? snapshot.header.cwd : '',
        createdAt: typeof snapshot.header.createdAt === 'number' ? snapshot.header.createdAt : 0,
        isSeeded: snapshot.header.isSeeded === true,
        origin: snapshot.header.origin === 'subagent' ? 'subagent' : 'session',
        sizeBytes: size,
        exists: live.length > 0,
        workspaceId: owner.get(id) ?? null,
        archived: sets.archived.has(id),
        pinned: sets.pinned.has(id),
        dir: live[0] ?? '',
      })
    }
    rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    return rows
  }

  async function deleteSession(id) {
    assertSessionId(id)
    if (await sessionInUse(id)) {
      return { id, deleted: false, freedBytes: 0, reason: 'in-use' }
    }
    const dirs = await sessionDirs(id)
    const derived = derivedPaths(id)
    const derivedPresent = [...derived.proj, ...derived.rewinds].filter((target) => existsSync(target))
    if (dirs.length === 0 && derivedPresent.length === 0) {
      const known = await ctx.sessionPersistence.stat(id).catch(() => undefined)
      if (known === undefined) return { id, deleted: false, freedBytes: 0, reason: 'missing' }
    }
    let freed = 0
    const errors = []
    for (const dir of dirs) {
      if (!isInside(sessionsRoot, dir) || path.basename(dir) !== id) {
        errors.push(`refused to remove ${dir}`)
        continue
      }
      freed += await walkSize(dir)
      try {
        await fsp.rm(dir, { recursive: true, force: true })
      } catch (error) {
        errors.push(describe(error))
      }
    }
    for (const file of derived.proj) {
      freed += sizeSync(file)
      try {
        await fsp.rm(file, { force: true })
      } catch (error) {
        errors.push(describe(error))
      }
    }
    for (const dir of derived.rewinds) {
      freed += await walkSize(dir)
      try {
        await fsp.rm(dir, { recursive: true, force: true })
      } catch (error) {
        errors.push(describe(error))
      }
    }
    // Durable registrations last: a failed file removal above leaves the
    // accounting intact, so the Session is still listed instead of vanishing
    // from the UI while its bytes stay on disk.
    const warnings = []
    if (errors.length === 0) {
      for (const ws of ctx.workspaceRegistry.list()) {
        if (!ws.sessionIds.some((existing) => String(existing) === id)) continue
        try {
          await ws.detachSession(id)
        } catch (error) {
          warnings.push(`detach: ${describe(error)}`)
        }
      }
      for (const method of ['unarchiveSession', 'unpinSession']) {
        try {
          await ctx.workspaceRegistry[method](id)
        } catch (error) {
          warnings.push(`${method}: ${describe(error)}`)
        }
      }
    }
    const removed = dirs.filter((dir) => !existsSync(dir))
    return {
      id,
      deleted: errors.length === 0 && removed.length === dirs.length && (dirs.length > 0 || derivedPresent.length > 0),
      freedBytes: freed,
      errors,
      warnings,
    }
  }

  async function deleteSessions(ids) {
    if (!Array.isArray(ids) || ids.length === 0) throw new CleanupError('bad-request', 'sessionIds is required')
    const results = []
    for (const id of ids.slice(0, 200)) {
      try {
        results.push(await deleteSession(String(id)))
      } catch (error) {
        results.push({ id: String(id), deleted: false, freedBytes: 0, reason: describe(error), errors: [describe(error)] })
      }
    }
    return { results, freedBytes: results.reduce((sum, row) => sum + (row.freedBytes ?? 0), 0) }
  }

  function describe(error) {
    if (error instanceof Error) return error.message
    return String(error)
  }

  // --------------------------------------------------------------------- files

  async function rootById(workspaceId) {
    const ws = ctx.workspaceRegistry.list().find((entry) => String(entry.id) === String(workspaceId))
    if (ws === undefined) throw new CleanupError('not-found', `unknown Workspace: ${String(workspaceId)}`, 404)
    return ws
  }

  function toRelative(root, absolute) {
    const rel = path.relative(root, absolute)
    return rel === '' ? '.' : rel.replace(/\\/g, '/')
  }

  async function listDir(workspaceId, dirRel) {
    const ws = await rootById(workspaceId)
    const root = await canonical(ws.path)
    const dir = dirRel === undefined || dirRel === '.' ? root : path.resolve(root, dirRel)
    if (!isInside(root, dir)) throw new CleanupError('forbidden', `${dirRel} is outside the workspace`, 403)
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch (error) {
      throw new CleanupError('fs-error', describe(error), 400)
    }
    const rows = []
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        rows.push({ name: entry.name, kind: 'link', sizeBytes: 0, path: full })
        continue
      }
      if (entry.isDirectory()) {
        rows.push({ name: entry.name, kind: 'dir', sizeBytes: await walkSize(full), path: full })
        continue
      }
      if (!entry.isFile()) continue
      const stat = await fsp.stat(full).catch(() => undefined)
      rows.push({ name: entry.name, kind: 'file', sizeBytes: stat?.size ?? 0, mtimeMs: stat?.mtimeMs ?? 0, path: full })
    }
    rows.sort((a, b) => b.sizeBytes - a.sizeBytes || a.name.localeCompare(b.name))
    return {
      workspaceId: ws.id,
      workspaceTitle: ws.title,
      root,
      dir,
      relDir: toRelative(root, dir),
      entries: rows.map((row) => ({ ...row, relPath: toRelative(root, row.path) })),
    }
  }

  async function topFiles(workspaceId, limit) {
    const ws = await rootById(workspaceId)
    const root = await canonical(ws.path)
    const wanted = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 200) : 40
    const found = []
    let seen = 0
    const stack = [root]
    while (stack.length > 0) {
      const current = stack.pop()
      let entries
      try {
        entries = await fsp.readdir(current, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        seen += 1
        if (seen > MAX_WALK_ENTRIES) break
        const full = path.join(current, entry.name)
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          stack.push(full)
          continue
        }
        if (!entry.isFile()) continue
        const stat = await fsp.stat(full).catch(() => undefined)
        if (stat === undefined) continue
        found.push({ name: entry.name, relPath: toRelative(root, full), sizeBytes: stat.size, mtimeMs: stat.mtimeMs, path: full })
        if (found.length > 4000) {
          found.sort((a, b) => b.sizeBytes - a.sizeBytes)
          found.length = 1000
        }
      }
    }
    found.sort((a, b) => b.sizeBytes - a.sizeBytes)
    return { workspaceId: ws.id, workspaceTitle: ws.title, root, totalBytes: found.reduce((sum, row) => sum + row.sizeBytes, 0), entries: found.slice(0, wanted) }
  }

  async function deleteFiles(workspaceId, relPaths) {
    const ws = await rootById(workspaceId)
    const root = await canonical(ws.path)
    if (!Array.isArray(relPaths) || relPaths.length === 0) throw new CleanupError('bad-request', 'paths is required')
    const results = []
    for (const relPath of relPaths.slice(0, 500)) {
      const target = path.resolve(root, String(relPath))
      if (!isInside(root, target) || norm(target) === norm(root)) {
        results.push({ path: String(relPath), deleted: false, freedBytes: 0, reason: 'outside-workspace' })
        continue
      }
      const exists = existsSync(target)
      if (!exists) {
        results.push({ path: String(relPath), deleted: false, freedBytes: 0, reason: 'missing' })
        continue
      }
      let freed = 0
      try {
        const stat = await fsp.lstat(target)
        freed = stat.isDirectory() ? await walkSize(target) : stat.size
        await fsp.rm(target, { recursive: true, force: true })
        results.push({ path: String(relPath), deleted: true, freedBytes: freed })
      } catch (error) {
        results.push({ path: String(relPath), deleted: false, freedBytes: 0, reason: describe(error) })
      }
    }
    return { results, freedBytes: results.reduce((sum, row) => sum + (row.freedBytes ?? 0), 0) }
  }

  async function overview() {
    const roots = workspaceRoots()
    const sessions = await listSessions()
    const files = []
    for (const ws of roots) {
      const root = await canonical(ws.path)
      const sizeBytes = existsSync(root) ? await walkSize(root) : 0
      files.push({
        id: ws.id,
        title: ws.title,
        path: ws.path,
        exists: existsSync(root),
        sizeBytes,
        sessionCount: sessions.filter((row) => row.workspaceId === ws.id && row.exists).length,
      })
    }
    return {
      dshHome: home,
      roots: files,
      sessions,
      totals: {
        sessionBytes: sessions.reduce((sum, row) => sum + (row.exists ? row.sizeBytes : 0), 0),
        sessionCount: sessions.filter((row) => row.exists).length,
        workspaceBytes: files.reduce((sum, row) => sum + row.sizeBytes, 0),
        archivedCount: sessions.filter((row) => row.archived && row.exists).length,
      },
    }
  }

  // ---------------------------------------------------------------- HTTP face

  const api = {
    overview: async () => overview(),
    'sessions.list': async () => ({ sessions: await listSessions() }),
    'sessions.delete': async (payload) => {
      const result = await deleteSessions(payload?.sessionIds)
      return { ...result, overview: await overview() }
    },
    'files.list': async (payload) => listDir(payload?.workspaceId, payload?.dir),
    'files.top': async (payload) => topFiles(payload?.workspaceId, payload?.limit),
    'files.delete': async (payload) => {
      const result = await deleteFiles(payload?.workspaceId, payload?.paths)
      return { ...result, overview: await overview() }
    },
  }

  async function readJsonBody(req) {
    const chunks = []
    let total = 0
    for await (const chunk of req) {
      total += chunk.length
      if (total > MAX_BODY_BYTES) throw new CleanupError('too-large', 'request body is too large', 413)
      chunks.push(chunk)
    }
    const text = Buffer.concat(chunks).toString('utf8').trim()
    if (text === '') return {}
    try {
      return JSON.parse(text)
    } catch {
      throw new CleanupError('bad-request', 'body is not JSON')
    }
  }

  function writeJson(res, status, value) {
    const body = JSON.stringify(value)
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(body)
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    handler: async (req, res) => {
      if (ctx.connection.requestRejection(req) !== undefined) {
        writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'method not allowed' } })
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
      const method = pathname.startsWith(`${ROUTE}/`) ? pathname.slice(ROUTE.length + 1) : undefined
      const handler = method !== undefined && Object.hasOwn(api, method) ? api[method] : undefined
      if (typeof handler !== 'function') {
        writeJson(res, 404, { ok: false, error: { code: 'not-found', message: `unknown method "${String(method)}"` } })
        return
      }
      try {
        const payload = await readJsonBody(req)
        const value = await handler(payload)
        writeJson(res, 200, { ok: true, value })
      } catch (error) {
        if (error instanceof CleanupError) {
          writeJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } })
          return
        }
        writeJson(res, 500, { ok: false, error: { code: 'internal', message: describe(error) } })
      }
    },
  }), 'space-cleaner: /space-cleaner/api routes')

  // ---------------------------------------------------------------- agent tool

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    let value = bytes
    let unit = 0
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024
      unit += 1
    }
    return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
  }

  function summarize(action, value) {
    if (action === 'status') {
      const totals = value.totals ?? {}
      const roots = (value.roots ?? [])
        .map((root) => `${root.id} "${root.title}" ${formatBytes(root.sizeBytes)}`)
        .join(', ')
      return `Sessions: ${totals.sessionCount ?? 0} (${formatBytes(totals.sessionBytes ?? 0)}, ${totals.archivedCount ?? 0} archived) · workspaces: ${roots}`
    }
    if (action === 'list_sessions') {
      return (value.sessions ?? [])
        .map((row) => {
          const title = row.title === '' ? '' : ` "${row.title}"`
          const flags = [row.archived ? 'archived' : '', row.pinned ? 'pinned' : '', row.exists ? '' : 'missing']
            .filter((flag) => flag !== '')
            .join(' ')
          return `${formatBytes(row.sizeBytes)}\t${row.id}${title}${flags === '' ? '' : ` ${flags}`}`
        })
        .join('\n')
    }
    if (action === 'delete_sessions' || action === 'delete_files') {
      const results = value.results ?? []
      const removed = results.filter((row) => row.deleted).length
      return `${removed}/${results.length} removed, ${formatBytes(value.freedBytes ?? 0)} reclaimed` +
        results.filter((row) => !row.deleted).map((row) => `\nkept ${row.id ?? row.path}: ${row.reason ?? 'unknown'}`).join('')
    }
    if (action === 'top_files' || action === 'list_files') {
      return (value.entries ?? []).slice(0, 20).map((row) => `${formatBytes(row.sizeBytes)}\t${row.relPath}`).join('\n')
    }
    return JSON.stringify(value).slice(0, 4000)
  }

  const tool = {
    name: 'space_cleaner',
    description:
      'Reclaim disk space used by DeepSeek Harness: list and delete stored Sessions (with their logs, derived caches and rewind snapshots) and list and delete files inside a registered workspace. Deleting a Session is irreversible and is refused while the Session is in use.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'list_sessions', 'delete_sessions', 'list_files', 'top_files', 'delete_files'],
          description: 'What to do. `status` returns the reclaimable totals; `list_*`/`top_files` inspect; `delete_*` remove.',
        },
        sessionIds: { type: 'array', items: { type: 'string' }, description: 'Session ids to delete (delete_sessions).' },
        workspaceId: { type: 'string', description: 'Workspace id from `status` (file actions).' },
        dir: { type: 'string', description: 'Workspace-relative directory to list (list_files); omit for the root.' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative paths to delete (delete_files).' },
        limit: { type: 'number', description: 'How many of the largest files to return (top_files); default 40.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        const action = typeof args?.action === 'string' ? args.action : 'status'
        return [{ type: 'text', text: summarize(action, value) }]
      },
    },
    async execute(args) {
      const action = typeof args?.action === 'string' ? args.action : ''
      switch (action) {
        case 'status':
          return await overview()
        case 'list_sessions':
          return { sessions: await listSessions() }
        case 'delete_sessions':
          return await deleteSessions(args?.sessionIds)
        case 'list_files':
          return await listDir(args?.workspaceId, args?.dir)
        case 'top_files':
          return await topFiles(args?.workspaceId, args?.limit)
        case 'delete_files':
          return await deleteFiles(args?.workspaceId, args?.paths)
        default:
          throw new CleanupError('bad-request', `unknown action: ${action}`)
      }
    },
  }

  ctx.effect(() => ctx.tools.register(tool), 'space-cleaner: space_cleaner tool')
}
