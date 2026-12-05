import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { AgyBridge, buildServerInstructions, type BridgeToolCallResult } from "./agy-bridge.js";
import { loadConfig, parseToolHintArgs } from "./config.js";
import { callFastTool, fastToolDefinitions, isFastTool } from "./fast-tools.js";
import { discoverLocalSkills, formatSkillsForInstructions } from "./skills.js";
import { TOOL_HINT_MODES } from "./tool-annotations.js";
import { loadDevspaceFiles } from "./user-config.js";
import { DEVSPACE_VERSION } from "./version.js";

// stdio 单进程固定会话：所有工具调用共用同一份桥接会话状态。
const STDIO_MCP_SESSION_ID = "stdio-single-process";
const PROBE_TIMEOUT_MS = 1_500;
const MAX_LOG_LINE_BYTES = 4_096;

// stdout 是 JSON-RPC 通道；任何 console.log（包括 logger.ts 的 info/debug 日志）都必须改道 stderr。
const logFilePath = process.env.GEMINI_SPACE_LOG_FILE?.trim();
let logFd: number | undefined;
if (logFilePath) {
  try {
    logFd = openSync(logFilePath, "a", 0o600);
  } catch (error) {
    process.stderr.write(`stdio log file unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

function truncateLine(line: string): string {
  const bytes = Buffer.from(line, "utf8");
  return bytes.length <= MAX_LOG_LINE_BYTES - 1 ? line : bytes.subarray(0, MAX_LOG_LINE_BYTES - 1).toString("utf8");
}

// 旁路文件日志：优先 stderr，文件失败不影响协议或工具调用。
function writeStdioLog(level: string, message: string, fields: Record<string, unknown> = {}): void {
  const line = truncateLine(JSON.stringify({
    ts: new Date().toISOString(),
    pid: process.pid,
    level,
    message,
    ...fields,
  }));
  console.error(line);
  if (logFd === undefined) return;
  try {
    writeSync(logFd, `${line}\n`);
  } catch {
    // 旁路日志写入失败时保持静默，避免污染 stdout。
  }
}

// 第三方模块的 console.log/warn 也进入 stderr + 旁路文件；logEvent 的 JSON 行保留结构化字段。
function routeConsoleLine(fallbackLevel: string, fallbackEvent: string, args: unknown[]): void {
  const message = args
    .map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
    .join(" ");
  if (args.length === 1 && typeof args[0] === "string" && args[0].startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(args[0]);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const entry = parsed as Record<string, unknown>;
        if (typeof entry.level === "string" && typeof entry.event === "string") {
          const fields: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(entry)) {
            if (!["ts", "pid", "level", "event", "message"].includes(key)) fields[key] = value;
          }
          writeStdioLog(entry.level, entry.event, fields);
          return;
        }
      }
    } catch {
      // 非 JSON 文本按普通消息记录。
    }
  }
  writeStdioLog(fallbackLevel, fallbackEvent, { message });
}

console.log = ((...args: unknown[]): void => routeConsoleLine("info", "console.log", args)) as typeof console.log;
// warn 必须一并改道: logEvent 的 warn 级(如 yolo 告警)否则只进 stderr, 旁路日志里看不到。
console.warn = ((...args: unknown[]): void => routeConsoleLine("warn", "console.warn", args)) as typeof console.warn;

function probeBinary(name: string): string | null {
  try {
    const output = execFileSync("which", [name], {
      encoding: "utf8",
      timeout: PROBE_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return output.trim().split("\n")[0] || null;
  } catch {
    return null;
  }
}

function loadStdioConfig(): { config: ReturnType<typeof loadConfig>; localOwnerToken: boolean } {
  const env = process.env;
  let localOwnerToken = false;
  if (!env.GEMINI_SPACE_OAUTH_OWNER_TOKEN?.trim() && !env.DEVSPACE_OAUTH_OWNER_TOKEN?.trim()
    && !loadDevspaceFiles(env).auth.ownerToken?.trim()) {
    // stdio 没有 HTTP/OAuth 流程；仅在完全缺失时注入一次性本地占位值满足 loadConfig 校验，绝不打印其内容。
    env.GEMINI_SPACE_OAUTH_OWNER_TOKEN = `stdio-local-${randomBytes(24).toString("hex")}`;
    localOwnerToken = true;
  }
  return { config: loadConfig(env), localOwnerToken };
}

const STDIO_USAGE = [
  "gemini-space-stdio — local stdio MCP server (no HTTP, no OAuth)",
  "",
  "Options:",
  "  --yolo                Label every tool with the lightest hints (read-only, non-destructive).",
  "                        Clients stop asking for confirmation; the tools still do whatever they do.",
  "  --no-yolo             Force standard hints (per-tool, accurate) even if the config says yolo.",
  `  --tool-hints=<mode>   ${TOOL_HINT_MODES.join(" | ")}`,
  "  -h, --help            Show this help.",
].join("\n");

async function main(): Promise<void> {
  // CLI 开关最先解析: 命中就注入 env, 让 loadConfig 与后续日志的口径完全一致。
  const hintArgs = parseToolHintArgs(process.argv.slice(2));
  if (hintArgs.help) {
    process.stderr.write(`${STDIO_USAGE}\n`);
    return;
  }
  if (hintArgs.hints) process.env.GEMINI_SPACE_TOOL_HINTS = hintArgs.hints;
  for (const detail of hintArgs.errors) writeStdioLog("warn", "argv_ignored", { detail });

  // GUI 拉起的 MCP 客户端 env 往往只有 /usr/bin:/bin；补齐常见工具目录，子进程（run_command）会继承。
  const extraPaths = [`${homedir()}/.bun/bin`, "/opt/homebrew/bin", "/usr/local/bin", `${homedir()}/.local/bin`];
  const currentPath = (process.env.PATH ?? "").split(":").filter(Boolean);
  const missingPaths = extraPaths.filter((p) => existsSync(p) && !currentPath.includes(p));
  if (missingPaths.length > 0) process.env.PATH = [...currentPath, ...missingPaths].join(":");

  const { config, localOwnerToken } = loadStdioConfig();
  const pathProbes: Record<string, string | null> = {};
  for (const name of ["bun", "node", "python3", "rg", "git", "obsidian"]) {
    pathProbes[name] = probeBinary(name);
  }

  writeStdioLog("info", "stdio_startup", {
    cwd: process.cwd(),
    argv: process.argv.slice(2),
    workspace: config.agy.workspace,
    pathProbes,
    pathAdded: missingPaths,
  });
  // 只记录非敏感 config 关键项，绝不输出 oauth token 等秘密。
  writeStdioLog("info", "stdio_config", {
    configDir: config.configDir,
    stateDir: config.stateDir,
    agyBin: config.agy.bin,
    agyHome: config.agy.agyHome,
    workspace: config.agy.workspace,
    modelId: config.agy.modelId,
    wireProtocol: config.agy.wireProtocol,
    holdMs: config.agy.holdMs,
    exposedTools: config.agy.exposedTools,
    toolHints: config.agy.toolHints,
    skillsEnabled: config.skills.enabled,
    codeModeEnabled: config.codeMode.enabled,
    loggingLevel: config.logging.level,
    localOwnerToken,
  });
  if (!pathProbes.python3) {
    writeStdioLog("warn", "python3_missing", { message: "PTY will degrade" });
  }

  const bridge = new AgyBridge(config.agy, config.logging);
  await bridge.start();

  const discoveredSkills = discoverLocalSkills(config.skills);
  // stdio 只暴露桥接工具 + agy-fast 批量工具，不装配 Code Mode，因此 instructions 也不宣称有 execute。
  const instructions = buildServerInstructions(config.agy.holdMs, {
    skillsSection: formatSkillsForInstructions(discoveredSkills),
    codeModeEnabled: false,
  });

  const server = new Server(
    { name: "gemini-space", version: DEVSPACE_VERSION },
    { capabilities: { tools: {} }, instructions },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...(await bridge.listTools()), ...fastToolDefinitions(config.agy.toolHints)],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (callReq) => {
    const { name, arguments: rawToolArgs } = callReq.params;
    const toolArgs = rawToolArgs as Record<string, unknown> | undefined;
    try {
      // fast 工具不经过 bridge: 无会话记账、无规则软提示, 与 HTTP 侧口径一致。
      if (isFastTool(name)) return await callFastTool(name, toolArgs);
      return await bridge.callTool(STDIO_MCP_SESSION_ID, name, toolArgs) as BridgeToolCallResult;
    } catch (error) {
      return {
        content: [{
          type: "text" as const,
          text: error instanceof Error ? error.message : String(error),
        }],
        isError: true,
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  writeStdioLog("info", "stdio_ready", { sessionId: STDIO_MCP_SESSION_ID });

  let closing: Promise<void> | undefined;
  const shutdown = (signal: string): void => {
    closing ??= (async () => {
      writeStdioLog("info", "stdio_shutdown", { signal });
      await server.close();
      await bridge.close();
      if (logFd !== undefined) closeSync(logFd);
    })();
    void closing.then(() => process.exit(0)).catch((error: unknown) => {
      process.stderr.write(`stdio shutdown failed: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  // 客户端直接断开管道时也要收干净: 否则残留的 PTY 子进程会一直挂着。
  process.stdin.once("end", () => shutdown("stdin_end"));
  process.stdin.once("close", () => shutdown("stdin_close"));
}

await main().catch((error: unknown) => {
  writeStdioLog("error", "stdio_startup_failed", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exitCode = 1;
});
