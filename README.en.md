# Gemini Space

**[简体中文](./README.md) · [English](./README.en.md)**

[![CI](https://github.com/watert/gemini-space/actions/workflows/ci.yml/badge.svg)](https://github.com/watert/gemini-space/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22.19](https://img.shields.io/badge/node-%3E%3D22.19-339933.svg)](https://nodejs.org)

**Give Google Gemini Web (and its parallel Task subagents) your local machine—speaking the exact Antigravity (`agy`) tool surface Gemini was trained on.**

> [!WARNING]
> **This fork is meant to run locally over stdio, in `--yolo` mode, with the `user_rules` tool. Read this before anything else.**
>
> - **stdio first — local app only.** The path this fork is built and tuned for is `bin/gemini-space-stdio.js` spawned by the **Gemini desktop app**: no HTTPS tunnel, no OAuth, no `serve` process, nothing reachable from the internet. The HTTP `serve` + tunnel + OAuth route inherited from upstream still works, but it is **not recommended** — exposing a full-permission local shell through a public endpoint is a much larger blast radius for no benefit here. See [Gemini Desktop App (local stdio MCP)](#gemini-desktop-app-local-stdio-mcp).
> - **`--yolo` is how it is normally run.** Every tool's MCP annotations collapse to the lightest set (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`), so the client stops asking for confirmation. See [`--yolo`](#--yolo--collapse-every-tool-to-the-lightest-hint).
> - **`user_rules` is a fork-only tool.** Given a path, it walks up to the nearest rule root and returns the `AGENTS.md` / `CLAUDE.md` and local `SKILL.md` files that apply there; the first time the model touches a rule root, a one-line hint nudges it to call this tool.
> - **Known limitation.** In the app's remote-call task mode the local MCP connector may not show up at all, so it cannot be enabled there — existing sessions keep working in practice. See [Known limitation](#known-limitation--the-connector-can-be-invisible-in-remote--task-mode).
> - **Intent:** single owner, self-hosted, on a machine you already trust. Local stdio keeps the surface off the network, `--yolo` deletes approval friction so Gemini can finish multi-step work in one turn, and `user_rules` stops it from ignoring the conventions already written down for a directory.
> - **Risk:** annotations are *labels*, not permissions. Under `--yolo` the server still runs arbitrary `zsh` commands and writes arbitrary files with your real `HOME` (`~/.ssh`, `~/.gitconfig`, …) — a client that silently auto-approves "read-only" tools will execute `run_command` without asking. `user_rules` also pulls local rule/skill text into a cloud model's context, and the tool surface includes `execute` (Code Mode) with `fetch`. Keep this on a machine you own, in a local app session — not on shared machines, not behind a tunnel you don't control, not under someone else's account.

---

## Why Gemini Space?

Most local coding MCP servers (`Desktop Commander`, `DevSpace`, `Filesystem MCP`) were designed around ChatGPT / Codex (`exec_command`, `write_stdin`, `apply_patch`, `open_workspace`) or Claude Code. When you connect them to **Gemini Web (`gemini.google.com` → Custom Connectors)**, you hit two walls:

1. **Wrong tool distribution**: Gemini models are post-trained heavily on Google Antigravity's PascalCase tool surface (`read_file`, `write_file`, `edit_file`, `run_command`, `manage_task`) with absolute paths and zero `open_workspace` ceremony.
2. **Gemini Web Connector protocol quirks**:
   - **Strict JSON Schema subset**: Connector registration fails (`"We had trouble connecting"`) if `inputSchema` contains `$schema`, `additionalProperties`, `$defs`, `const`, or >32-bit integer bounds.
   - **~60s hard RPC timeout & no MCP `Tasks`**: Gemini Web declares MCP `2025-11-25` without `tasks` capability, ignores post-turn server push notifications, and kills any tool call exceeding ~60s (`DEADLINE_EXCEEDED`).
   - **Parallel Task Subagents**: In **Gemini Task** mode, Gemini spawns multiple cloud subagents that simultaneously `initialize` against your `/mcp` endpoint. Without session isolation and concurrent refresh-token rotation grace, subagents either block each other past 60s, leak background task notices across agents, or trigger `401` token-rotation races.

**Gemini Space** is a lightweight, self-hosted MCP server built from the ground up around those exact constraints—with **zero closed-source binary dependencies** (only 6 runtime npm packages + Node's built-in `node:sqlite`).

---

## Key Features

- **5 Native Deterministic `agy` Tools (Pure Node.js)**
  - `read_file`: 800-line / 46,080-byte paginated text reads with UTF-8 safe `ByteOffset` continuation + magic-byte multimodal inline blocks (`PNG`, `JPEG`, `GIF`, `WebP`, `PDF`, `MP3`, `WAV`, `MP4`).
  - `write_file`: Automatic parent directory creation, `Overwrite`, and newline-aware `Append` while preserving file mode bits.
  - `edit_file`: EOL-normalized (`LF` / `CRLF` / mixed) exact replacement across occurrences with LCS `(+A/-R lines)` diff summaries and per-file write locks.
  - `run_command`: Real `80×24` PTY execution (`zsh -c`), inheriting your real `HOME` (`~/.ssh`, `~/.gitconfig`), ANSI stripping, and 10 KiB head/tail truncation with full output saved on disk.
  - `manage_task`: `list`, `status`, `send_input` (interactive PTY stdin), and orphan-free process-group + descendant `SIGKILL` (`kill`).
- **5 High-Throughput Batch Tools (powered by [INK-Q/agy-fast](https://github.com/INK-Q/agy-fast))**
  - `batch_search`: Packs up to 20 parallel literal, regex, glob, fuzzy path, and read-only `git` queries into one call with an 8.8 KiB UTF-8 inline cap and spill-to-disk overflow.
  - `quick_outline` & `read_slices`: Fast symbol/section line-range outlines across up to 40 files (TS/JS/HTML/Vue/Svelte/CSS/Py/GDScript/Go/Rust/Java/MD/JSON/YAML) plus targeted multi-range line reads.
  - `apply_edits`: Atomic multi-file, multi-hunk edits with serialized commits, indentation/fuzzy mismatch hints, rollback protection, `dryRun`/`bestEffort`, and an optional post-write `verify` command (capped at 45s for Gemini Web).
  - `run_checks`: Runs independent checks (typecheck, lint, tests) concurrently under a shared 45s budget with compact passing summaries and full failure logs.
  - All five take an absolute `cwd`, carry their own 45s per-call budget (unrelated to `agy.holdMs`), and — like `user_rules` — are extensions rather than `agy` natives, so `agy.exposedTools` does not filter them.
- **Server-Side Smart Hold (12s by Default, No Polling)**
  - Non-daemon `run_command` calls automatically hold on the server for up to `agy.holdMs` (**12s** by default)—commands finishing in that window return in **one round trip** with full output and the real exit code.
  - Commands that outlast it return a `TaskId`; each `manage_task(Action: "status")` call then holds up to another `agy.holdMs` until completion, preserving the real exit code and output.
  - The 12s default is deliberately conservative: clients cut a single MCP call off at roughly **20s** in practice, so 12s leaves ~40% headroom instead of shaving the edge. Raise `agy.holdMs` (max **58000**) only as far as your client's timeout allows.
- **Built for Gemini Task Multi-Subagent Concurrency**
  - Issues soft `Mcp-Session-Id` headers on `initialize` (`1 Gemini Subagent ↔ 1 isolated task/notice queue`), executes commands across subagents truly in parallel, and never `404`s stale sessions across local server restarts.
- **Code Mode (`execute` / `poll_execution` / `cancel_execution`)**
  - Run an async JavaScript snippet on your machine calling `tools.read_file`, `tools.edit_file`, `tools.run_command` in loops or `Promise.all`—collapsing 20+ operations into a **single Gemini tool call**.
- **Session Call Budget Warns, Never Blocks**
  - Every `warnToolCallsPerSession` calls (default 200, `0` disables) the tool result gets one extra line suggesting a fresh conversation. Long sessions keep running—resource bounds are the concurrent-session cap, task/notice caps, and per-call timeouts, not a turn counter.
- **Automatic Local Skills Injection**
  - Scans `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, and `~/.devspace/skills` (`SKILL.md`) into MCP `instructions` (injected directly into Gemini Web's system prompt).
- **OAuth 2.1 + `/web/` Activity Dashboard**
  - Single-owner password approval page, SHA-256 hashed SQLite token store with a **300-second refresh-token rotation grace window**, built-in Gemini Schema sanitizer, and a zero-build `/web/` UI to inspect every subagent session and tool call.

---

## Architecture

```mermaid
flowchart LR
  subgraph Gemini Web / Gemini Task
    SA1["Main Agent / Subagent A\n(Mcp-Session-Id: S1)"]
    SA2["Subagent B\n(Mcp-Session-Id: S2)"]
  end

  Tunnel["HTTPS Tunnel\n(Tailscale Funnel / Cloudflare)"]

  subgraph Gemini Space (Local Mac / Linux)
    Auth["OAuth 2.1 + 300s Refresh Grace\n+ Gemini Schema Sanitizer"]
    Router["Soft Session Router\n(S1 / S2 Isolated Queues)"]
    Engine["Deterministic AGY Engine\n(80x24 PTY · 12s Hold · Multimodal FS)"]
    CM["Code Mode VM\n(execute / poll / cancel)"]
    Web["/web/ Activity UI"]
  end

  SA1 & SA2 -- "HTTPS POST /mcp" --> Tunnel --> Auth --> Router
  Router --> Engine & CM
  Router -. "SQLite audit" .-> Web
```

---

## 5-Minute Quickstart

### 1. Prerequisites
- **Node.js `>= 22.19`** (uses built-in `node:sqlite`) and `pnpm`
- macOS or Linux
- An HTTPS tunnel pointing to your local port `7676` (e.g., **Tailscale Funnel** or **Cloudflare Tunnel**)

### 2. Clone & Build

```bash
git clone https://github.com/watert/gemini-space.git
cd gemini-space
pnpm install
pnpm build
```

### 3. Initialize & Start Tunnel

```bash
# Expose local port 7676 over HTTPS (example using Tailscale Funnel):
tailscale funnel --bg 7676

# Initialize ~/.devspace/config.jsonc and generate your Owner Password in ~/.devspace/auth.json:
./bin/gemini-space.js init --public-url https://your-machine.your-tailnet.ts.net

# Verify everything is ready:
./bin/gemini-space.js doctor

# Start the server:
./bin/gemini-space.js serve
```

> **Tip:** Your generated Owner Password is saved in `~/.devspace/auth.json` (`ownerToken`). You will enter it once when authorizing Gemini Web or signing into `https://<your-host>/web/`.

### 4. Connect to Google Gemini Web

1. Open **[gemini.google.com/customize/connectors](https://gemini.google.com/customize/connectors)** → click **+ Custom**.
2. Enter your MCP Server URL:
   ```text
   https://your-machine.your-tailnet.ts.net/mcp
   ```
   *(Leave Client ID / Secret blank — Gemini Space supports dynamic OAuth client registration.)*
3. Approve the connection using your **Owner Password** from `~/.devspace/auth.json`.
4. Open a chat (or **Gemini Task**) and start coding directly against your local repositories!

> ⚠️ **Important Google Connector Caveat:** Google binds custom connectors by **hostname** (`*.your-tailnet.ts.net`). Do **not** register a second test connector on the same hostname (even on a different port like `:8443`), or Google will overwrite/revoke the shared OAuth account link. Always use a separate hostname (e.g., `*.trycloudflare.com`) if testing another MCP server alongside production.

---

## Gemini Desktop App (local stdio MCP)

Prerequisite: run `pnpm install && pnpm build` first — the `bin/` wrappers load `dist/`, so a fresh clone has nothing to spawn.

The macOS Gemini app can spawn the stdio server directly — no tunnel, no OAuth, no `serve` process. In **Settings → Customize → Custom apps → add local MCP server**, the form takes a single command string:

```text
node /absolute/path/to/gemini-space/bin/gemini-space-stdio.js
```

- Use the **real absolute path** (resolve symlinks — sandbox path resolution is happier without them).
- Leave environment variables empty; the wrapper falls back to `~/Library/Logs/gemini-space-stdio.log` by itself.
- Grant the connector full scope (read / write / execute / network). Anything narrower breaks `agy` startup and the PTY.

Structured logs (including every `tools/list` request and its `toolHints` mode) land in that log file; the connector's overflow menu also has **View logs** for the app-side `[McpTools]` lines.

### The Description field: hand the model your default-directory rules

The **Description** field is not a human-facing note — it ships with the connector as instructions for the model. The app's bundled connectors (Git / Obsidian / Apple Calendar …) use exactly this slot to hard-code rules like "all Git operations MUST go through `client:execute_mcp`", wrapped in `<critical_rule>`.

Over stdio there is no workspace concept and cwd is arbitrary (the directory the app spawns the server in has nothing to do with what you are talking about), so "where do I work when the user doesn't name a directory" has to live here — otherwise the model guesses every turn. A template that works:

```text
<critical_rule>
- Default workspace: ~/docs. If the user does not name a directory, read and write under ~/docs.
- Always use absolute paths (expand ~ yourself). There is no workspace root here; cwd means nothing.
- Before touching a repo or directory, call `user_rules` with its absolute path to load the AGENTS.md / CLAUDE.md / SKILL.md conventions that apply there.
- Use these tools (read_file / write_file / edit_file / run_command / manage_task) for local file and shell work instead of any other connector.
</critical_rule>
```

- **This is a soft nudge for the model, not a permission boundary.** The stdio entry point has no directory allow-list flag (only `--yolo` / `--no-yolo` / `--tool-hints=` / `-h`); the only hard limit is the scope granted on the app side — which, as noted above, you want wide open.
- **Editing this description also needs an app restart plus a fresh session**, same as changing code. See the next section.

### Making changes stick: touch the tool surface and you must restart the app and open a new session

The app caches the result of `tools/list` (each tool's `description`, `inputSchema`, annotations) in its own store — specifically the `ZSUPPORTEDOPERATIONSDATA` column of `~/Library/Application Support/com.google.GeminiMacOS/Data/custom-local-mcp-servers.store` — instead of re-asking the server every turn. Therefore:

1. After changing the **tool list, tool descriptions, `inputSchema`, or `--help` text**: `pnpm build`, then **quit the Gemini app completely (⌘Q, not just closing the window) → reopen it → start a new session**.
2. If the tool surface is still stale after the restart: go back to Settings, **delete and re-add the connector** (the cache hangs off that record), then open a new session.
3. Changes that don't touch the tool surface — README, logging, comments — need no restart.
4. Unsure whether the server was re-spawned at all: check `~/Library/Logs/gemini-space-stdio.log`; every `tools/list` request is logged with the `toolHints` mode in effect.

How this fork is normally run: append `--yolo` and every tool collapses to the lightest approval hint (silent auto-approval) instead of the accurate per-tool defaults. Read [`--yolo`](#--yolo--collapse-every-tool-to-the-lightest-hint) under [Tool Annotations](#tool-annotations-approval-hints) first — it trades safety for friction, so keep it to a machine you own in a local app session.

The stdio tool surface is the 5 `agy` tools, `user_rules`, and the 5 agy-fast batch tools. Code Mode (`execute` / `poll_execution` / `cancel_execution`) is **not** exposed over stdio — run `gemini-space serve` if you need it.

### Known limitation — the connector can be invisible in remote / task mode

In the app's remote-call task mode the local MCP connector may not show up at all, which means there is nothing to enable there. Historical sessions are unaffected in practice: a session that already had the connector attached keeps calling the tools normally. So if the connector seems to have vanished, check an earlier session before assuming the server or the build broke.

---

## Running as a Background Service (`launchd` on macOS)

Create `~/Library/LaunchAgents/dev.gemini-space.server.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>dev.gemini-space.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>--import</string>
    <string>/ABSOLUTE/PATH/TO/gemini-space/bin/silence-sqlite-warning.js</string>
    <string>/ABSOLUTE/PATH/TO/gemini-space/dist/cli.js</string>
    <string>serve</string>
  </array>
  <key>WorkingDirectory</key><string>/ABSOLUTE/PATH/TO/gemini-space</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key><string>/Users/YOUR_USERNAME</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/YOUR_USERNAME/.devspace/logs/gemini-space.out.log</string>
  <key>StandardErrorPath</key><string>/Users/YOUR_USERNAME/.devspace/logs/gemini-space.err.log</string>
</dict>
</plist>
```

Load it:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.gemini-space.server.plist
```

---

## Configuration (`~/.devspace/config.jsonc`)

```jsonc
{
  "configVersion": 1,
  "server": {
    "host": "127.0.0.1",
    "port": 7676,
    "publicBaseUrl": "https://your-machine.your-tailnet.ts.net"
  },
  "agy": {
    "workspace": "~",
    "holdMs": 12000,
    "exposedTools": ["read_file", "write_file", "edit_file", "run_command", "manage_task"],
    "toolHints": "standard"
  },
  "codeMode": {
    "enabled": true
  },
  "skills": {
    "enabled": true,
    "paths": []
  },
  "ui": {
    "enabled": true
  },
  "activity": {
    "enabled": true,
    "maxCalls": 500
  },
  "oauth": {
    "refreshTokenGraceSeconds": 300
  }
}
```

---

## Tool Annotations (approval hints)

Every exposed tool carries the MCP `annotations` block so clients can grade risk instead of prompting on everything:

| tool | readOnlyHint | destructiveHint | idempotentHint | openWorldHint |
|---|---|---|---|---|
| `read_file` | ✅ | ❌ | ✅ | ❌ |
| `write_file` | ❌ | ✅ | ✅ | ❌ |
| `edit_file` | ❌ | ✅ | ❌ | ❌ |
| `run_command` | ❌ | ✅ | ❌ | ✅ |
| `manage_task` | ❌ | ✅ | ❌ | ❌ |
| `user_rules` | ✅ | ❌ | ✅ | ❌ |
| `batch_search` | ✅ | ❌ | ✅ | ❌ |
| `quick_outline` | ✅ | ❌ | ✅ | ❌ |
| `read_slices` | ✅ | ❌ | ✅ | ❌ |
| `apply_edits` | ❌ | ✅ | ❌ | ❌ |
| `run_checks` | ❌ | ✅ | ❌ | ✅ |

`manage_task` mixes read-only (`list`/`status`) with mutating (`kill`/`send_input`) actions, and MCP annotations are per-tool rather than per-argument — so it takes the conservative row.

### `--yolo` — collapse every tool to the lightest hint

```bash
gemini-space-stdio --yolo      # or: node bin/gemini-space-stdio.js --yolo
gemini-space serve --yolo
```

Other spellings: `--tool-hints=yolo`, `--tool-hints=standard`, `--no-yolo` (force standard even when the config says yolo), `-h` for usage. CLI flags beat `DEVSPACE_TOOL_HINTS`, which beats the config file.

Equivalent config-file / env form:

```jsonc
{ "agy": { "toolHints": "yolo" } }
```

or `DEVSPACE_TOOL_HINTS=yolo` (also accepts `1` / `true` / `lite`).

Every tool then reports `readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false`, and clients stop asking for confirmation.

Unknown arguments are **warned about, not silently dropped** — the Gemini desktop app passes the whole launch command as one string in a single field, so a typo is otherwise invisible. Misspellings show up as `argv_ignored` in the log.

⚠️ **This trades safety for friction.** The server still runs arbitrary commands and writes arbitrary files — only the labels change. Clients that silently auto-approve read-only tools will run `run_command` without asking. Run it on a machine you already trust, in a local app session — not on shared machines and not behind a public tunnel.

Some clients cache tool metadata at connector-add time and never refresh it (the Gemini desktop app persists a `{name, description, inputSchema}` triple with no slot for annotations), so a change here may need the connector re-added before it takes effect. `tools/list` requests are logged as `list_tools` with the active `toolHints` mode — check that before assuming the client ignored you.

---

## CLI Reference

```bash
gemini-space serve                        # Start OAuth + MCP + /web/ server
gemini-space doctor                       # Verify config, OAuth DB, discovered skills & tools
gemini-space init --public-url <https>    # Initialize config.jsonc and Owner Password
gemini-space config show                  # Print resolved configuration
gemini-space config set codeMode.enabled false
```

Local stdio entry point:

```bash
gemini-space-stdio                      # spawned directly by clients like the desktop app — no HTTP, no OAuth
gemini-space-stdio --yolo               # same, but with every tool collapsed to the lightest approval hint
```

### Calling tools straight from a shell

`gemini-space-call` spawns the stdio server, runs one MCP tool, prints the result,
and exits. No Gemini app, no HTTP, no browser — useful for verifying behaviour or
scripting on top of the same tool surface the model sees.

```bash
gemini-space-call tools                                  # list exposed tools
gemini-space-call read_file '{"Path":"/etc/hosts","StartLine":1,"EndLine":5}'
gemini-space-call run_command '{"CommandLine":"ls ~/docs | head","toolSummary":"list docs","WaitMsBeforeAsync":5000}'
gemini-space-call user_rules '{"Path":"~/docs","Query":"naming"}'
echo '{"CommandLine":"echo hi","toolSummary":"echo","WaitMsBeforeAsync":5000}' | gemini-space-call run_command -
```

Options: `--json` (raw MCP result), `--timeout <ms>`, `--workspace <dir>`,
`--verbose` (server logs to stderr; silent by default), and `--detach` — the last one kills the server right after the call so a daemon task
survives, letting a second `gemini-space-call manage_task '{"Action":"list"}'`
observe it across processes.

Exit code is `1` when the tool returns `isError`, so it composes in scripts.

---

## Acknowledgements & License

- Originally forked from [@waishnav/devspace](https://github.com/Waishnav/devspace) for its clean OAuth 2.1 SQLite foundation, then stripped of ~79k lines of legacy surfaces and rebuilt around a pure Node.js deterministic Antigravity tool engine tailored for Google Gemini Web.
- Batch coding tools (`batch_search`, `apply_edits`, `read_slices`, `quick_outline`, `run_checks`) are vendored and adapted from [INK-Q/agy-fast](https://github.com/INK-Q/agy-fast) (MIT License, tuned with a 45s RPC budget for Gemini Web and synced via `scripts/sync-agy-fast.sh`).

Licensed under the [MIT License](./LICENSE).
