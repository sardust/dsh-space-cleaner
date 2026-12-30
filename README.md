# dsh-space-cleaner

Delete what DeepSeek Harness keeps on disk — stored Sessions *and* workspace files — from one settings page.

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](LICENSE)
[![License: MITNA-1.0](https://img.shields.io/badge/license-MITNA--1.0-E11D48)](LICENSE)
[![version](https://img.shields.io/badge/version-0.1.0-informational.svg)](https://github.com/sardust/dsh-space-cleaner/releases/tag/v0.1.0)

## Why

DSH can *archive* a Session, but archiving only hides it: the id goes into
`~/.dsh/storages/workspace.json` and the Session's log, derived cache and rewind
snapshots stay on disk forever. There is no delete button anywhere in the UI, and no
Host service to do it for you.

This plugin adds that missing step. It walks the same files DSH itself writes, removes
them, and only then updates the registry — never the other way around, so a failed delete
can't leave the UI pointing at a Session whose log is gone.

## What it does

**Sessions** — every stored Session (`session-*`, `import-*` and bare-uuid subagent
Sessions), with title, size, age, owning workspace and archived / pinned / subagent
badges. Select any number and delete.

A Session delete removes, in this order:

| # | Path | What |
| - | --- | --- |
| 1 | `<dsh-home>/sessions/<encoded-cwd>/<id>/` | the Session log directory (recursive) |
| 2 | `<dsh-home>/storages/session_projcache/sessions/<id>.json` | derived projection cache (both prefixed and bare-uuid names are tried) |
| 3 | `<dsh-home>/rewind-snapshots/<id>` | rewind snapshots |
| 4 | registry | `detachSession` + removal from `archivedSessionIds` / `pinnedSessionIds` |

Step 4 runs only when 1–3 succeeded. A Session that a process currently holds
(including the Session you are talking in) is refused — otherwise the next flush would
write it straight back.

**Workspace files** — browse any registered workspace (each row shows its size), or sort
by largest file, then delete one or many. Paths must resolve inside a registered
workspace root; a root itself can never be deleted.

## Install

Clone the repository, then install the directory as a bundle from the Harness plugin
manager:

```bash
git clone https://github.com/sardust/dsh-space-cleaner.git
```

```
plugin_manager  action=install_bundle  target=<absolute path to the cloned directory>
```

The plugin manager links the directory into the active profile — no `pnpm`, no build
step, no `package.json` editing by hand. Host-side JS changes load after a DSH restart
(or a remove/install cycle); `client.js` changes load on the next page refresh.

## Use

Three faces, one implementation:

| Face | Where |
| --- | --- |
| Settings page | Settings → **Space cleaner** (order 55, right after Plugins) |
| Agent tool | `space_cleaner` — actions `status`, `list_sessions`, `delete_sessions`, `list_files`, `top_files`, `delete_files` |
| HTTP | `POST /space-cleaner/api/<method>` — fenced same-origin route used by the page |

Each destructive action asks for inline confirmation first and then reports what was
actually reclaimed. The tool messages look like:

```
1/1 removed, 79.4 KB reclaimed
0/1 removed — kept session-c5d1…: in-use
```

## Safety

- **Deletion is permanent.** Nothing goes to the recycle bin; there is no undo.
- Paths are resolved and compared case-insensitively against registered workspace roots.
  Symlinks are not followed, `..` cannot escape.
- Session ids must be UUIDs (optionally `session-` / `import-` prefixed), so a crafted id
  cannot point at another directory.
- The HTTP route rejects non-Harness connections (403), non-POST requests (405) and
  bodies over 1 MiB.
- Working Sessions are detected through `sessionPersistence.open(id, 'write')`; an
  `SessionAlreadyOwnedError` means "in use, refuse".

## Compatibility

Built against the DSH Host/Client service contracts of the 2026-11 desktop build
(`dsh-web-app` + Cordis loader). No Harness Client package is required at runtime —
React comes from the browser module table, the section owns its `sc-`-prefixed styles, and
all colors come from `--dsw-alias-*` theme tokens, so light and dark both work.

## Layout

```
index.js          Host: session/file operations, HTTP route, space_cleaner tool
client.js         Client: the settings section (sessions + workspace files)
cordis.patch.yml  bundle patch (inserts the space-cleaner entry)
locale/en.json    display metadata
locale/zh.json    display metadata (Chinese)
icon.svg          settings navigation icon
```

## 中文简介

DSH 的「归档」只是隐藏，会话日志、派生缓存和回滚快照仍然占着磁盘，而且界面上没有
任何删除入口。这个插件补上那一步：

- **会话**：列出本机全部已存储会话（标题 / 大小 / 归档 / 置顶 / 子代理标记），
  可单个或批量删除；先删磁盘文件、成功后才改注册表；正在使用的会话会被拒绝。
- **工作区文件**：按目录浏览（显示每项大小）或按「最大文件」排序，批量删除；
  路径必须落在已注册工作区内。

入口有三处：设置 → **空间清理**、Agent 工具 `space_cleaner`、同源 HTTP 路由
`/space-cleaner/api/*`。删除不可撤销，不进回收站，每次操作都有二次确认。

## License

[MITNC-1.1 AND MITNA-1.0](LICENSE) © 2026 sardust
