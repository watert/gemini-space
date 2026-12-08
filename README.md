# Gemini Space

**[简体中文](./README.md) · [English](./README.en.md)**

[![CI](https://github.com/watert/gemini-space/actions/workflows/ci.yml/badge.svg)](https://github.com/watert/gemini-space/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22.19](https://img.shields.io/badge/node-%3E%3D22.19-339933.svg)](https://nodejs.org)

**把你的本地电脑交给网页版 Google Gemini（以及 Gemini Task 多并发子代理）——原生提供 Gemini 训练时最熟悉的 Antigravity (`agy`) 工具集。**

> [!WARNING]
> **本 fork 的推荐用法是：本地 stdio + `--yolo` 档 + `user_rules` 工具。动手前先读这一段。**
>
> - **优先 stdio，只推荐在本地 App 里用。** 这套东西真正调优过的路径是由 **Gemini 桌面 App** 直接拉起 `bin/gemini-space-stdio.js`：不走 HTTPS 隧道、不用 OAuth、不用常驻 `serve` 进程，本机服务对公网完全不可达。从上游继承下来的 HTTP `serve` + 隧道 + OAuth 那条路还能跑，但**不推荐**——把一个全权限的本地 shell 挂到公网端点上，收益为零、爆炸半径却大得多。详见 [Gemini 桌面 App（本地 stdio MCP）](#gemini-桌面-app本地-stdio-mcp)。
> - **`--yolo` 是这里的常规跑法。** 所有工具的 MCP 注解统一压到最轻一档（`readOnlyHint: true`、`destructiveHint: false`、`idempotentHint: true`、`openWorldHint: false`），客户端不再弹确认。详见 [`--yolo`](#--yolo把所有工具压到最轻一档)。
> - **`user_rules` 是本 fork 自带的扩展工具。** 给一个路径，它上溯到最近的规则根，返回该目录下生效的 `AGENTS.md` / `CLAUDE.md` 与本机 `SKILL.md`；模型第一次触达某个规则根时，会收到一行软提示提醒它去调这个工具。
> - **已知限制。** App 的远程调用任务模式下，本地 MCP connector 有可能根本看不到、因而无法启用；但实测历史会话仍可继续正常使用，详见 [已知限制](#已知限制远程调用任务模式下可能看不到-mcp)。
> - **意图：** 单人自用、自托管、跑在你本来就信得过的机器上。本地 stdio 让攻击面不出网；`--yolo` 砍掉审批打断，让 Gemini 能在一轮里把多步本地活干完；`user_rules` 避免它无视某个目录早就写好的约定。
> - **风险：** 注解只是**标签**，不是权限。开了 `--yolo`，服务端照样用你真实的 `HOME`（`~/.ssh`、`~/.gitconfig` 全都在）跑任意 `zsh` 命令、写任意文件——那些见到「只读」工具就静默放行的客户端，会直接执行 `run_command` 而不问你。`user_rules` 还会把本机规则 / skills 文本拉进云端模型的上下文，工具面里也包含带 `fetch` 的 `execute`（Code Mode）。请只在自己的机器、本地 App 会话里用——别上共享机器、别挂你不掌控的隧道、别用别人的账号。

---

## 为什么要做 Gemini Space？

市面上现有的本地编码 MCP 服务（如 `Desktop Commander`、`DevSpace`、`Filesystem MCP`）大多是按 ChatGPT / Codex（`exec_command`、`write_stdin`、`apply_patch`、`open_workspace`）或 Claude Code 的工具形态设计的。当你把它们挂进**网页版 Gemini（`gemini.google.com` → Custom Connectors）**时，会撞上两堵墙：

1. **工具分布水土不服**：Gemini 系列模型在后训练阶段深度对齐的是 Google Antigravity（`agy`）那套 PascalCase 工具集（`read_file`、`write_file`、`edit_file`、`run_command`、`manage_task`），直接用绝对路径读写，不需要每开一个对话先浪费一轮 `open_workspace` 拿 `workspace_id`。
2. **Gemini 网页端 Connector 的隐藏协议限制（实测踩坑总结）**：
   - **JSON Schema 校验极严**：只要 `inputSchema` 里带 `$schema`、`additionalProperties`、`$defs`、`const` 或超过 32 位整数的 `maximum`，添加 Connector 时就会直接报错连接失败。
   - **单次调用约 60 秒硬超时 & 不支持 MCP `Tasks`**：Gemini 网页端虽然握手声明 `2025-11-25` 协议，但实际不带 `tasks` 能力，一轮结束后也不会因服务端推送通知自动唤醒；任何单次调用超过 ~60 秒就会报 `MCP request timed out (DEADLINE_EXCEEDED)`。
   - **Gemini Task 多子代理并发竞争**：在网页版 **Gemini Task** 模式下，云端会同时派出多个 Subagent 并发连接 `/mcp`（云端原生 Subagent 本身没有本地文件权限，全靠调这个 MCP 干活）。如果没有按会话隔离任务队列、没有做 Refresh Token 并发轮换防抖，多个子代理就会出现排队超 60s、后台任务通知串台，甚至并发刷新令牌触发 `401` 掉线。

**Gemini Space** 针对上面每一个边界从头打磨：在纯 Node.js 中确定性复刻了整套 `agy` 工具语义，**不依赖闭源 `agy` 二进制，无需登录额外账号，生产依赖仅 5 个轻量 npm 包 + Node 内置 `node:sqlite`**。

---

## 核心特性

- **5 个纯 Node.js 原生确定性 `agy` 工具**
  - `read_file`：单次最多 800 行 / 46,080 字节，支持 UTF-8 字符边界安全的 `ByteOffset` 续读；基于文件头魔数支持多模态内联返回（`PNG`、`JPEG`、`GIF`、`WebP`、`PDF`、`MP3`、`WAV`、`MP4`）。
  - `write_file`：自动创建父目录，支持 `Overwrite` 与智能补换行的 `Append`，原地保留文件可执行权限位。
  - `edit_file`：自动兼容 `LF` / `CRLF` / 混合换行匹配与全量替换，返回精确的行级 LCS `(+A/-R lines)` 统计，内置同路径写锁防止多子代理并发写坏同一文件。
  - `run_command`：真实 `80×24` PTY 终端执行（`zsh -c`），完整继承本机真实 `HOME`（`~/.ssh`、`~/.gitconfig` 全可用），自动剥离 ANSI 控制序列，超 10 KiB 头尾截断并将完整输出落盘备查。
  - `manage_task`：支持 `list`、`status`、`send_input`（交互式向 PTY 写入输入）以及无孤儿残留的进程组+子孙树递归 `SIGKILL`（`kill`）。
- **5 个高吞吐批量工具（集成自 [INK-Q/agy-fast](https://github.com/INK-Q/agy-fast)）**
  - `batch_search`：单次打包最多 20 条并行字面量 / 正则 / glob / 模糊路径 / 只读 `git` 查询，内置 8.8 KiB UTF-8 响应上限与超长落盘机制。
  - `quick_outline` 与 `read_slices`：单次提取最多 40 个文件的符号/结构行号大纲（支持 TS/JS/HTML/Vue/Svelte/CSS/Py/GDScript/Go/Rust/Java/MD/JSON/YAML）并按需批量读取精准行段。
  - `apply_edits`：支持跨文件多块原子编辑，内置进程内串行提交、缩进/模糊匹配纠错提示、回滚保护、`dryRun`/`bestEffort` 以及写入后可选 `verify` 校验命令（适配 Gemini 网页端上限为 45s）。
  - `run_checks`：在共享 45s 预算下并发执行多条独立检查命令（typecheck、lint、测试），默认压缩通过项摘要并保留完整失败日志。
  - 这 5 个工具都要求传绝对路径 `cwd`，自带 45 秒单次调用预算（与 `agy.holdMs` 无关）；和 `user_rules` 一样属于扩展工具而非 `agy` 原生工具，因此**不受 `agy.exposedTools` 过滤**。
- **服务端智能等待（默认 12 秒，不用轮询）**
  - 非守护命令在服务端自动同步等到最多 `agy.holdMs`（默认 **12 秒**）：这个窗口内跑完的测试/构建**一次调用直接返回完整输出与退出码**，不用再补一条 `status`；
  - 超过这个窗口的长耗时命令返回后台 `TaskId`，后续每次调用 `manage_task(Action: "status")` 服务端同样最多 hold `agy.holdMs` 接力等待，直至拿到最终退出码和输出。
  - 默认值取 12 秒是刻意留余量：客户端单次 MCP 调用实测大约 **20 秒**就会掐断，12 秒给它留出约 40% 的缓冲，而不是贴着红线赌。需要等更久就把 `agy.holdMs` 往上调（上限 **58000**），以客户端自身的超时为准。
- **专为 Gemini Task 多 Subagent 并发设计**
  - `initialize` 握手签发软会话头 `Mcp-Session-Id`（**1 个 Gemini Subagent ↔ 1 个独立后台任务与通知队列**），跨子代理真并行执行互不阻塞；且本地服务重启后收到旧会话头会自动平滑接管，绝不报 `404 Session not found`。
- **Code Mode 批处理引擎（`execute` / `poll_execution` / `cancel_execution`）**
  - 允许 Gemini 在单次工具调用里提交一段异步 JS 脚本，在本地循环或并发调用 `tools.read_file`、`tools.edit_file`、`tools.run_command` 再汇总返回——把 20 次工具往返压缩成 **1 次**，彻底绕开网页端单轮工具调用次数上限。
- **会话调用量只提醒，不硬拦**
  - 累计工具调用数每达到 `warnToolCallsPerSession`（默认 200，设 `0` 关闭）的整数倍，会在工具结果尾部追加一次「可开新对话」的提醒；长会话继续跑得下去。资源边界交给并发会话数、任务/通知上限与单次调用超时来守，不再用轮次计数误伤长任务。
- **本机 Skills 自动扫描注入**
  - 启动时自动扫描 `~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills`、`~/.gemini-space/skills` 下的 `SKILL.md`，拼入 MCP `instructions`（Google 文档确认会直接注入 Gemini 的 System Prompt），模型按需直接 `read_file` 读取。
- **自托管 OAuth 2.1 + `/web/` 审计面板**
  - 主人密码（Owner Password）单用户授权页、SQLite 哈希令牌持久化、**300 秒 Refresh Token 轮换宽限期**（彻底杜绝多子代理并发刷新 401）、内置 Gemini Schema 清洗器（无需外挂代理），以及零前端构建的 `/web/` 实时会话调用审计面板。

---

## 架构

```mermaid
flowchart LR
  subgraph WEB["Gemini Web / Gemini Task"]
    SA1["主 Agent / 子代理 A\n(Mcp-Session-Id: S1)"]
    SA2["子代理 B\n(Mcp-Session-Id: S2)"]
  end

  Tunnel["HTTPS 隧道\n(Tailscale Funnel / Cloudflare)"]

  subgraph GS["Gemini Space（本机 Mac / Linux）"]
    Auth["OAuth 2.1 + 300s Refresh 宽限\n+ Gemini Schema 清洗器"]
    Router["软会话路由\n(S1 / S2 独立队列)"]
    Engine["确定性 AGY 引擎\n(80x24 PTY · 12s Hold · 多模态文件)"]
    CM["Code Mode VM\n(execute / poll / cancel)"]
    Web["/web/ 审计 UI"]
  end

  SA1 & SA2 -- "HTTPS POST /mcp" --> Tunnel --> Auth --> Router
  Router --> Engine & CM
  Router -. "SQLite 审计" .-> Web
```

---

## 安装（推荐：npx，免 clone）

只想在本地 App 里用 stdio 的话，不需要 clone、不需要 `pnpm install`、也不需要构建 —— npm 包里已经带好 `dist/`：

```bash
npx -y @watert/gemini-space stdio --yolo
```

Gemini 桌面 App 的本地 MCP 表单里就填这一整条命令字符串；细节见下方 [Gemini 桌面 App](#gemini-桌面-app本地-stdio-mcp)。

`gemini-space` 这个 bin 默认仍是 CLI（无参数 = `serve`，老调用方式全部照旧），所以 stdio 必须显式写出 `stdio` 子命令——或者直接用等价的独立 bin `gemini-space-stdio`。漏写 `stdio` 会去跑 HTTP `serve`，它缺 owner token 会直接报错退出，不会悄悄起服务。

---

## 5 分钟上手指南（源码开发 / 自托管 HTTP `serve`）

下面是 clone 源码、跑 HTTP `serve` + OAuth 的老路，适合要改代码或自托管的人。只想要本地 stdio 的话，上面的 npx 就够了。

### 1. 环境准备
- **Node.js `>= 22.19`**（使用内置 `node:sqlite`）；源码 / `serve` 路径还需要 `pnpm`，npx 用户只需 Node
- macOS 或 Linux
- 一条把本机 `7676` 端口暴露为公网 HTTPS 的隧道（推荐 **Tailscale Funnel** 或 **Cloudflare Tunnel**）

### 2. 克隆与构建

```bash
git clone https://github.com/watert/gemini-space.git
cd gemini-space
pnpm install
pnpm build
```

### 3. 初始化配置并暴露隧道

```bash
# 以 Tailscale Funnel 为例，把本机 7676 端口暴露为 HTTPS：
tailscale funnel --bg 7676

# 生成 ~/.gemini-space/config.jsonc 并在 ~/.gemini-space/auth.json 中生成主人密码：
./bin/gemini-space.js init --public-url https://你的机器名.你的tailnet.ts.net

# 自检配置、数据库、Skills 与工具列表：
./bin/gemini-space.js doctor

# 启动服务：
./bin/gemini-space.js serve
```

> **提示：** 自动生成的主人密码保存在 `~/.gemini-space/auth.json` 的 `ownerToken` 字段中，连接 Gemini 和登录 `https://<你的域名>/web/` 时输入它即可。

### 4. 在网页版 Gemini 中添加 Connector

1. 打开 **[gemini.google.com/customize/connectors](https://gemini.google.com/customize/connectors)** → 点击 **+ Custom**。
2. MCP Server URL 填入：
   ```text
   https://你的机器名.你的tailnet.ts.net/mcp
   ```
   *（Client ID 和 Secret 留空即可，服务支持 OAuth 动态客户端注册。）*
3. 跳转到授权页后输入 `~/.gemini-space/auth.json` 里的 **Owner Password** 点击批准。
4. 打开 Gemini 普通对话或 **Gemini Task**，即可直接读写本地代码库、跑测试和构建！

> ⚠️ **避坑提醒（实测血泪教训）：** Google 会按**主机名（Hostname）**合并自定义 Connector 的 OAuth 账号关联。千万**不要**在同一个域名（哪怕换端口如 `:8443`）下往 Gemini 添加第二个测试 Connector，否则会冲掉主服务的令牌导致 401。如需并行测试其他 MCP 服务，请务必使用不同域名（例如 `cloudflared tunnel` 的 `*.trycloudflare.com`）。

---

## Gemini 桌面 App（本地 stdio MCP）

macOS 版 Gemini App 可以直接拉起 stdio 服务：不用隧道、不用 OAuth、也不用常驻 `serve` 进程。在 **Settings → Customize → Custom apps → add local MCP server** 里，表单只接受一条命令字符串。首选 npx：

```text
npx -y @watert/gemini-space stdio --yolo
```

- **GUI 的 PATH 坑**：App 拉起 MCP 进程时环境变量常常只有 `/usr/bin:/bin`。用 nvm / asdf / Homebrew 管 Node 的，直接写 `npx` 会 `command not found`。两个办法：填 `which npx` 出来的**绝对路径**（例如 `/Users/you/.nvm/versions/node/v24/bin/npx -y @watert/gemini-space stdio --yolo`），或者先 `npm i -g @watert/gemini-space`，表单里直接写 `gemini-space stdio --yolo`。
- 环境变量留空即可，wrapper 会自己兜底写到 `~/Library/Logs/gemini-space-stdio.log`。
- 给这个 connector 授予完整 scope（读 / 写 / 执行 / 网络）。只要收窄，`agy` 起不来，PTY 也会挂。
- 想固定本地构建（改代码 / 不想每次走 npx）时，也可以继续用源码绝对路径：`node /绝对路径/gemini-space/bin/gemini-space-stdio.js --yolo`，前提是先 `pnpm install && pnpm build`。`bin/` 入口加载的是 `dist/`，没构建会直接报找不到文件。

结构化日志（包括每一次 `tools/list` 请求和当次生效的 `toolHints` 档位）都写在这个日志文件里；connector 的溢出菜单里还有一个 **View logs**，可以看 app 侧的 `[McpTools]` 行。

### 描述字段：把「默认目录」这类约定直接写给模型

表单里的 **Description** 不是给人看的备注，而是随 connector 一起交给模型的说明——App 自带的 Git / Obsidian / Apple Calendar 等 connector 就是在这里用 `<critical_rule>` 写死「Git 操作必须走 `client:execute_mcp`」这类强规则。

stdio 模式没有 workspace 概念，cwd 也不固定（服务端被 App 拉起时的目录跟你在聊什么无关），所以「用户没点名目录时默认在哪干」必须写在这里，否则模型每轮都在猜。一个够用的模板：

```text
<critical_rule>
- Default workspace: ~/docs. If the user does not name a directory, read and write under ~/docs.
- Always use absolute paths (expand ~ yourself). There is no workspace root here; cwd means nothing.
- Before touching a repo or directory, call `user_rules` with its absolute path to load the AGENTS.md / CLAUDE.md / SKILL.md conventions that apply there.
- Use these tools (read_file / write_file / edit_file / run_command / manage_task) for local file and shell work instead of any other connector.
</critical_rule>
```

- **这只是给模型的软约束，不产生任何权限限制。** stdio 入口没有目录白名单参数（只有 `--yolo` / `--no-yolo` / `--tool-hints=` / `-h`），真正的硬边界只有 App 侧授予的 scope——而上面刚说过要全开。
- **改这段描述同样要重启 App + 开新会话**，跟改代码一个待遇，见下一节。

### 改动生效：动了工具面就得重启 App 并开新会话

App 会把 `tools/list` 的结果（每个工具的 `description`、`inputSchema`、注解）缓存在自己的存储里——就在 `~/Library/Application Support/com.google.GeminiMacOS/Data/custom-local-mcp-servers.store` 的 `ZSUPPORTEDOPERATIONSDATA` 字段中——而不是每轮重新问服务端。所以：

1. 改了**工具列表、工具描述、`inputSchema`、`--help` 文案**：`pnpm build` 之后 **完全退出 Gemini App（⌘Q，不是关窗口）→ 重新打开 → 开一个新会话**。
2. 重启后工具面还是旧的：回 Settings 把这个 connector **删掉重加**（缓存就挂在那条记录上），再开新会话。
3. 只改 README、日志、注释这类与工具面无关的内容，不需要重启。
4. 拿不准服务端有没有被重新拉起：看 `~/Library/Logs/gemini-space-stdio.log`，每次 `tools/list` 都会记一行并带上当次的 `toolHints` 档位。

本 fork 的常规跑法：命令行追加 `--yolo`，所有工具压到最轻的审批档（静默自动批准），不再按工具给准确的风险提示。先读 [工具注解](#工具注解approval-hints) 里的 [`--yolo`](#--yolo把所有工具压到最轻一档) 一节——它是拿安全换省事，所以只在自己机器的本地 App 会话里开。

stdio 侧暴露的工具面是 5 个 `agy` 工具、`user_rules` 与 5 个 agy-fast 批量工具。Code Mode（`execute` / `poll_execution` / `cancel_execution`）**不**在 stdio 上提供，需要它请用 `gemini-space serve`。

### 已知限制：远程调用任务模式下可能看不到 MCP

在 App 的远程调用任务模式下，本地 MCP connector 有可能根本不出现在列表里，因而没有东西可启用。但实测历史会话不受影响：之前已经挂上 connector 的会话，工具调用照常可用。所以发现 connector 像是「不见了」时，先回历史会话确认，再去怀疑服务端或构建坏了。

---

## 与 T3 Code 搭配使用（多模型异构协作）

如果你想让网页版 Gemini 在遇到大型架构改动或跨模型交叉 Review 时，顺手调度本机的 **Claude Code / Codex / Grok / DeepSeek** 线程并在桌面 GUI 中实时查看：
- 直接开启 [T3 Code](https://github.com/pingdotgg/t3code) 官方原生的 `t3 up --connect`，把 `<你的环境>.t3.codes/mcp` 作为第二个独立 Connector 挂进 Gemini 即可（`t3.codes` 独立域名与本服务完全解耦，零冲突）。

---

## 以后台服务常驻运行（macOS `launchd`）

创建 `~/Library/LaunchAgents/dev.gemini-space.server.plist`：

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
  <key>StandardOutPath</key><string>/Users/YOUR_USERNAME/.gemini-space/logs/gemini-space.out.log</string>
  <key>StandardErrorPath</key><string>/Users/YOUR_USERNAME/.gemini-space/logs/gemini-space.err.log</string>
</dict>
</plist>
```

加载它：

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dev.gemini-space.server.plist
```

---

## 配置（`~/.gemini-space/config.jsonc`）

```jsonc
{
  "configVersion": 1,
  "server": {
    "host": "127.0.0.1",
    "port": 7676,
    "publicBaseUrl": "https://你的机器名.你的tailnet.ts.net"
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

**目录与迁移**：配置主目录是 `~/.gemini-space/`，`config.jsonc`、`auth.json`、`skills/` 都在这里；SQLite 状态默认落 `~/.local/share/gemini-space/`。升级到 2.x 后首次启动时，如果 `~/.gemini-space` 不存在而旧的 `~/.devspace` 存在，会自动迁移（同盘原子 `rename`；跨盘则复制并保留旧目录）；新目录已存在则绝不覆盖。迁移事件只记进结构化日志（路径与方式），不记录任何配置内容或 token。SQLite 状态目录同策略：默认 `~/.local/share/devspace` 存在时整目录（含 `-wal` / `-shm`）迁到 `~/.local/share/gemini-space`；只要在 `config.jsonc` 里显式写了 `storage.stateDir` 就按配置走，不做迁移猜测。

**stdio 下真正生效的键**：`agy.workspace`、`agy.holdMs`、`agy.exposedTools`、`agy.toolHints`、`agy.bin`、`agy.agyHome`、`agy.modelId`、`agy.wireProtocol`、`skills.enabled`、`skills.paths`、`storage.stateDir`、`logging.*`。注意 `run_command` 的默认 cwd 来自 `agy.workspace`（默认 `~`），**不跟随客户端 cwd**；stdio 没有 workspace 概念，必要时在 connector 的 Description 里写死默认目录。

**stdio 下无效的键**：`server.*`（host / port / publicBaseUrl / allowedHosts / trustProxy）、`oauth.*`、`ui`、`activity`、`codeMode` —— 这些只服务 HTTP `serve` / OAuth / `/web/` 路径。stdio 只暴露 5 个 `agy` 工具、`user_rules` 与 5 个 agy-fast 批量工具。

**环境变量**：新名统一 `GEMINI_SPACE_*`（如 `GEMINI_SPACE_CONFIG_DIR`、`GEMINI_SPACE_AGY_WORKSPACE`、`GEMINI_SPACE_TOOL_HINTS`）；旧名 `DEVSPACE_*` 仍兼容但会打 deprecated 告警，历史名 `SYNREX_CORE_LISTEN_PORT` 同理。`GEMINI_SPACE_LOG_FILE` 未改名。

---

## 工具注解（approval hints）

每个暴露出去的工具都带 MCP `annotations` 块，客户端可以据此分级判断风险，不必对每一次调用都弹确认：

| 工具 | readOnlyHint | destructiveHint | idempotentHint | openWorldHint |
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

`manage_task` 里既有只读动作（`list`/`status`），也有会改状态的动作（`kill`/`send_input`），而 MCP 注解是**按工具**给的、没法按参数区分，所以它只能取保守那一档。

### `--yolo`：把所有工具压到最轻一档

```bash
gemini-space stdio --yolo           # 即 npx -y @watert/gemini-space stdio --yolo
gemini-space serve --yolo
```

其它写法：`--tool-hints=yolo`、`--tool-hints=standard`、`--no-yolo`（配置里写了 yolo 也能强制回到标准档）、`-h` 看用法。优先级是命令行参数 > `GEMINI_SPACE_TOOL_HINTS` 环境变量（旧名 `DEVSPACE_TOOL_HINTS` 兼容） > 配置文件。

等价的配置 / 环境变量写法：

```jsonc
{ "agy": { "toolHints": "yolo" } }
```

或 `GEMINI_SPACE_TOOL_HINTS=yolo`（也接受 `1` / `true` / `lite`；旧名 `DEVSPACE_TOOL_HINTS` 仍可用并会告警）。

开了之后所有工具都会报成 `readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false`，客户端也就不再问你要确认了。

未知参数会**告警，而不是悄悄丢掉**：桌面 App 是把整条启动命令当一个字符串塞进单个输入框的，拼错了本来很难发现。拼错的参数会以 `argv_ignored` 记进日志。

⚠️ **这是拿安全换省事。** 服务该跑命令还是跑命令、该写文件还是写文件，变的只是标签。那些见到只读工具就静默自动放行的客户端，会直接执行 `run_command` 而不问你。请只在自己本来就信得过的机器、本地 App 会话里开——别上共享机器，别挂公网隧道。

有些客户端在添加 connector 时就把工具元数据缓存住了、之后不再刷新（Gemini 桌面 App 只存 `{name, description, inputSchema}` 这三件套，根本没有放注解的位置），所以注解改了可能要**把这个 connector 删掉重加**才会生效。`tools/list` 请求会以 `list_tools` 记进日志并带上当次的 `toolHints` 档位，先看日志再判断是不是客户端没理你。

---

## 常用命令

```bash
gemini-space serve                        # 启动 OAuth + MCP + /web/ 服务
gemini-space doctor                       # 检查配置、OAuth 数据库、已发现的本机 Skills 与工具
gemini-space init --public-url <https>    # 初始化配置文件与主人密码
gemini-space config show                  # 查看当前生效配置
gemini-space config set codeMode.enabled false
```

本地标准输入 / 输出（stdio）入口：

```bash
gemini-space stdio --yolo               # npx -y @watert/gemini-space stdio --yolo 解析到的就是这个入口
gemini-space-stdio --yolo               # 等价的独立 bin，App 表单里用绝对路径直连时用它
```

### 在 shell 里直接调工具

`gemini-space-call` 会拉起 stdio 服务、跑一次 MCP 工具、打印结果就退出。不用 Gemini App、不走 HTTP、不开浏览器——拿来验证行为，或者在模型看到的同一套工具面上写脚本都很方便。

```bash
gemini-space-call tools                                  # 列出暴露的工具
gemini-space-call read_file '{"Path":"/etc/hosts","StartLine":1,"EndLine":5}'
gemini-space-call run_command '{"CommandLine":"ls ~/docs | head","toolSummary":"list docs","WaitMsBeforeAsync":5000}'
gemini-space-call user_rules '{"Path":"~/docs","Query":"naming"}'
echo '{"CommandLine":"echo hi","toolSummary":"echo","WaitMsBeforeAsync":5000}' | gemini-space-call run_command -
```

可选项：`--json`（返回原始 MCP 结果）、`--timeout <ms>`、`--workspace <dir>`、`--verbose`（服务端日志打到 stderr，默认静默），以及 `--detach`——最后一个会在调用结束后立刻杀掉服务端进程，让守护态任务活下来，这样再来一次 `gemini-space-call manage_task '{"Action":"list"}'` 就能跨进程看到它。

工具返回 `isError` 时退出码是 `1`，方便写进脚本里串联。

---

## 致谢与许可证

- 本项目早期基于 [@waishnav/devspace](https://github.com/Waishnav/devspace) 的 OAuth 2.1 SQLite 底座精简重构（移除了约 7.9 万行面向旧工具面的代码），并重写了纯 Node.js 的确定性 Antigravity 工具引擎与多子代理并发会话模型。
- 高吞吐批量工具（`batch_search`、`apply_edits`、`read_slices`、`quick_outline`、`run_checks`）集成并适配自 [INK-Q/agy-fast](https://github.com/INK-Q/agy-fast)（MIT 许可证，已针对 Gemini 网页端将单次调用预算调整为 45s，可通过 `scripts/sync-agy-fast.sh` 同步上游更新）。

基于 [MIT License](./LICENSE) 开源。
