# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0]

### Breaking

- **Package renamed to `@watert/gemini-space`** (unscoped `gemini-space` on npm is an unrelated package). `npx -y @watert/gemini-space stdio --yolo` starts the local stdio server.
- **`stdio` is now an explicit subcommand** — `gemini-space` stays the CLI (no arguments = `serve`, so every existing invocation keeps working) and gains `gemini-space stdio [--yolo]`. The standalone `gemini-space-stdio` / `gemini-space-call` bins are unchanged; the legacy `devspace` bin is removed. `bin/gemini-space-stdio.js` now also redirects `console.info` / `console.debug` to stderr and loads its entry through a dynamic import, so no module can print to stdout before the redirect is installed.
- **Config directory moved from `~/.devspace` to `~/.gemini-space`** (`config.jsonc`, `auth.json`, `skills/`), and `storage.stateDir` defaults to `~/.local/share/gemini-space`. On first launch the old directory is migrated automatically: atomic `rename` on the same disk, copy-and-keep-legacy across disks, and never overwriting an existing new directory. The default SQLite state directory (`~/.local/share/devspace` → `~/.local/share/gemini-space`) is migrated the same way, whole directory including `-wal` / `-shm`; an explicitly configured `storage.stateDir` is never touched.
- **Env names moved from `DEVSPACE_*` to `GEMINI_SPACE_*`** (including `DEVSPACE_CONFIG_DIR` → `GEMINI_SPACE_CONFIG_DIR`). Old names still work but log a deprecation warning; `SYNREX_CORE_LISTEN_PORT` is treated the same way. `GEMINI_SPACE_LOG_FILE` is unchanged.

### Added

- **`prepack` / `prepare` build hooks** so a tarball from a clean clone always contains `dist/` (previously `files` listed `dist` while `.gitignore` ignored it, producing a broken package).

### Changed

- **Docs** now lead with `npx -y @watert/gemini-space --yolo` and call out the desktop app's PATH trap; the source `pnpm install && pnpm build` flow moved down into the source-development section.
- **Configuration docs** list the keys that actually apply over stdio, note that `run_command` uses `agy.workspace` instead of the client cwd, and mark `server.*` / `oauth.*` / `ui` / `activity` / `codeMode` as HTTP-only.
- **Dropped `@clack/prompts`** from dependencies (zero references in `src/`).

## [1.2.0]

### Added

- **agy-fast batch tools** — `batch_search`, `apply_edits`, `read_slices`, `quick_outline` and `run_checks`, vendored from [INK-Q/agy-fast](https://github.com/INK-Q/agy-fast) (MIT, `src/agy-fast/`). Each takes an absolute `cwd` and carries its own 45s per-call budget, independent of `agy.holdMs`; output over 8.8 KiB spills to disk instead of being truncated. They are extensions rather than `agy` natives, so `agy.exposedTools` does not filter them — same rule as `user_rules`.
- **Batch tools in the annotation ledger** — `batch_search` / `quick_outline` / `read_slices` are read-only, `apply_edits` is destructive, `run_checks` is destructive and open-world. Like every other tool they collapse to the lightest hints under `--yolo`.

### Changed

- **`stdio` exposes the batch tools** alongside the 5 `agy` tools and `user_rules`. Code Mode stays HTTP-only.
- **`stdio` shuts down on stdin `end` / `close`** as well as `SIGINT` / `SIGTERM`, so a client that simply drops the pipe no longer leaves PTY children behind.

### Fixed

- **`stdio` instructions no longer advertise Code Mode.** They were built with `codeModeEnabled: config.codeMode.enabled` while `tools/list` only returned bridge tools, so with Code Mode enabled the model was told about an `execute` tool it could not call.

## [1.1.0]

Everything below is work done on top of the upstream fork.

### Added

- **`stdio` entry point (`gemini-space-stdio`)** — the Gemini desktop app can now spawn the server directly. No HTTPS tunnel, no OAuth, no `serve` process: point the app at `node /absolute/path/to/bin/gemini-space-stdio.js` and it talks MCP over stdin/stdout.
- **`user_rules` tool** — given a directory, walks up to the nearest rule root and reports the `AGENTS.md` / `CLAUDE.md` and local `SKILL.md` files that apply there (optionally filtered by a query). Read-only, and unaffected by `agy.exposedTools` since it never runs local commands.
- **`gemini-space-call` CLI** — spawns the stdio server, runs a single MCP tool, prints the result, and exits. Lets you exercise the exact tool surface the model sees from a plain shell, and script on top of it (exit code `1` when the tool returns `isError`).
- **MCP tool annotations ledger** — every exposed tool now carries `readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`, so clients can grade risk per tool instead of prompting on everything. `manage_task` deliberately takes the conservative row, because MCP annotations are per-tool while its actions mix reads (`list` / `status`) with mutations (`kill` / `send_input`).
- **`--yolo` hint mode** — `gemini-space-stdio --yolo` / `gemini-space serve --yolo` collapses every tool to the lightest annotation set (silent auto-approval). Also available as `--tool-hints=yolo|standard`, `--no-yolo`, `DEVSPACE_TOOL_HINTS`, or `agy.toolHints` in the config file. It trades safety for friction — the server still runs arbitrary commands and writes arbitrary files. Unknown CLI arguments are reported as `argv_ignored` in the log rather than silently dropped.

### Changed

- **`agy.holdMs` re-tuned for real client timeouts** — the server-side synchronous wait now defaults to a value that leaves headroom under the client's ~20s per-call ceiling, so short commands still complete in one round trip without the client timing out and retrying.
- **Log visibility** — the stdio wrapper falls back to its own log file when no environment is configured, structured logs record every `tools/list` request together with the active `toolHints` mode, and the CLI keeps server output silent unless `--verbose` is passed.
- **`tools` output in `gemini-space-call`** is collapsed to one line per tool.

## [1.0.0]

Initial fork: the upstream OAuth 2.1 SQLite foundation plus the MCP server base, rebuilt around a pure Node.js deterministic Antigravity (`agy`) tool engine.
