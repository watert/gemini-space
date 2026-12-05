import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { LoggingConfig } from "./logger.js";
import type { OAuthConfig } from "./oauth-provider.js";
import { readEnvCompat } from "./env-compat.js";
import { expandHomePath } from "./path-utils.js";
import { TOOL_HINT_MODES, type ToolHintMode } from "./tool-annotations.js";
import { loadDevspaceFiles, migrateDefaultStateDir } from "./user-config.js";

export interface AgyBridgeConfig {
  bin: string;
  workspace: string;
  agyHome: string;
  modelId: string;
  wireProtocol: "genai" | "openai";
  holdMs: number;
  callTimeoutMs: number;
  warnToolCallsPerSession: number;
  sessionIdleTtlMs: number;
  exposedTools: string[];
  /** MCP tool annotations 档位, 见 tool-annotations.ts; yolo = 全部报最轻一档 */
  toolHints: ToolHintMode;
}

export interface ServerConfig {
  configDir: string;
  stateDir: string;
  host: string;
  port: number;
  listenPort: number;
  oauth: OAuthConfig;
  allowedHosts: string[];
  publicBaseUrl: string;
  agy: AgyBridgeConfig;
  skills: { enabled: boolean; paths: string[] };
  codeMode: { enabled: boolean };
  ui: { enabled: boolean };
  activity: { enabled: boolean; maxCalls: number };
  logging: LoggingConfig;
}

export function resolveDefaultAgyBin(env: NodeJS.ProcessEnv = process.env): string {
  const agyBinOverride = readEnvCompat(env, "AGY_BIN")?.trim();
  if (agyBinOverride) {
    return resolve(expandHomePath(agyBinOverride));
  }
  return join(homedir(), ".local", "bin", "agy");
}

/** env 取值: yolo/1/true/lite 与 standard/default/0/false; 无法识别时返回 undefined 交给配置文件 */
function parseToolHints(raw: string | undefined): ToolHintMode | undefined {
  const value = raw?.trim().toLowerCase();
  if (!value) return undefined;
  if (["yolo", "1", "true", "lite", "minimal"].includes(value)) return "yolo";
  if (["standard", "default", "0", "false"].includes(value)) return "standard";
  return undefined;
}

/**
 * 解析 hint 相关 CLI 开关, 供 stdio 入口与 `serve` 共用。
 * 优先级: CLI 开关 > GEMINI_SPACE_TOOL_HINTS (旧名 DEVSPACE_TOOL_HINTS 兼容) > 配置文件。
 * 不认识的参数不静默丢弃 —— 客户端表单是一整行字符串, 打错字必须能看见。
 */
export function parseToolHintArgs(argv: readonly string[]): {
  hints?: ToolHintMode;
  errors: string[];
  help: boolean;
} {
  const errors: string[] = [];
  let hints: ToolHintMode | undefined;
  let help = false;
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--yolo") {
      hints = "yolo";
      continue;
    }
    if (arg === "--no-yolo") {
      hints = "standard";
      continue;
    }
    const match = /^--tool-hints(?:=(.*))?$/.exec(arg);
    if (!match) {
      errors.push(`unknown argument: ${arg}`);
      continue;
    }
    const value = (match[1] ?? "").trim().toLowerCase();
    if ((TOOL_HINT_MODES as readonly string[]).includes(value)) {
      hints = value as ToolHintMode;
    } else {
      errors.push(`invalid --tool-hints value: ${value || "(empty)"}; expected ${TOOL_HINT_MODES.join("|")}`);
    }
  }
  return { hints, errors, help };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const files = loadDevspaceFiles(env);
  const stored = files.config;
  const stateDir = migrateDefaultStateDir(stored.storage.stateDir, env);
  const host = stored.server.host;
  const port = stored.server.port;
  // SYNREX_CORE_LISTEN_PORT 是最早的历史名, 与 DEVSPACE_LISTEN_PORT 一并视为 legacy。
  const listenPortOverride = readEnvCompat(env, "LISTEN_PORT", ["SYNREX_CORE_LISTEN_PORT"]);
  const listenPort = listenPortOverride !== undefined ? parseListenPort(listenPortOverride) : port;

  const publicBaseUrl = parsePublicBaseUrl(
    stored.server.publicBaseUrl ?? localPublicBaseUrl(host, port),
  );

  const derivedAllowedHosts = [
    "localhost",
    "127.0.0.1",
    "::1",
    host,
    new URL(publicBaseUrl).hostname,
    ...stored.server.allowedHosts,
  ];

  const workspace = resolve(
    expandHomePath(readEnvCompat(env, "AGY_WORKSPACE") ?? stored.agy.workspace),
  );
  const agyHome = resolve(
    expandHomePath(readEnvCompat(env, "AGY_HOME") ?? stored.agy.agyHome ?? join(stateDir, "agy-home")),
  );
  const agyBin = stored.agy.bin
    ? resolve(expandHomePath(stored.agy.bin))
    : resolveDefaultAgyBin(env);
  const exposedToolsEnv = readEnvCompat(env, "AGY_TOOLS");
  const codeModeEnv = readEnvCompat(env, "CODE_MODE");

  return {
    configDir: files.dir,
    stateDir,
    host,
    port,
    listenPort,
    oauth: {
      ownerToken: parseRequiredSecret(
        readEnvCompat(env, "OAUTH_OWNER_TOKEN") ?? files.auth.ownerToken,
      ),
      accessTokenTtlSeconds: stored.oauth.accessTokenTtlSeconds,
      refreshTokenTtlSeconds: stored.oauth.refreshTokenTtlSeconds,
      refreshTokenGraceSeconds: stored.oauth.refreshTokenGraceSeconds,
      scopes: stored.oauth.scopes,
      allowedResourceUrls: stored.oauth.allowedResourceUrls,
      allowedRedirectHosts: stored.oauth.allowedRedirectHosts,
    },
    allowedHosts: normalizeAllowedHosts(derivedAllowedHosts),
    publicBaseUrl,
    agy: {
      bin: agyBin,
      workspace,
      agyHome,
      modelId: readEnvCompat(env, "AGY_MODEL") ?? stored.agy.modelId,
      wireProtocol: stored.agy.wireProtocol,
      holdMs: stored.agy.holdMs,
      callTimeoutMs: stored.agy.callTimeoutMs,
      warnToolCallsPerSession: stored.agy.warnToolCallsPerSession,
      sessionIdleTtlMs: stored.agy.sessionIdleTtlMs,
      exposedTools: exposedToolsEnv
        ? exposedToolsEnv.split(",").map((s) => s.trim()).filter(Boolean)
        : stored.agy.exposedTools,
      toolHints: parseToolHints(readEnvCompat(env, "TOOL_HINTS")) ?? stored.agy.toolHints,
    },
    skills: {
      enabled: stored.skills.enabled,
      paths: stored.skills.paths,
    },
    codeMode: {
      enabled: codeModeEnv === "0"
        ? false
        : codeModeEnv === "1"
          ? true
          : stored.codeMode.enabled,
    },
    ui: {
      enabled: stored.ui.enabled,
    },
    activity: {
      enabled: stored.activity.enabled,
      maxCalls: stored.activity.maxCalls,
    },
    logging: {
      ...stored.logging,
      trustProxy: stored.server.trustProxy,
    },
  };
}

function parseListenPort(raw: string): number {
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 1 || n > 65_535) {
    throw new Error(`Invalid listen port override: ${raw}`);
  }
  return n;
}

function normalizeAllowedHosts(hosts: string[]): string[] {
  if (hosts.includes("*")) return ["*"];
  return Array.from(new Set(hosts.map((h) => h.trim()).filter(Boolean)));
}

function parseRequiredSecret(value: string | undefined): string {
  const secret = value?.trim();
  if (!secret) {
    throw new Error("OAuth owner token is required. Run: gemini-space-cli init");
  }
  if (secret.length < 16) {
    throw new Error("OAuth owner token must be at least 16 characters long.");
  }
  return secret;
}

function parsePublicBaseUrl(value: string): string {
  const parsed = new URL(value);
  parsed.hash = "";
  parsed.search = "";
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  return parsed.toString().replace(/\/$/, "");
}

function localPublicBaseUrl(host: string, port: number): string {
  const publicHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const formattedHost = publicHost.includes(":") && !publicHost.startsWith("[")
    ? `[${publicHost}]`
    : publicHost;
  return `http://${formattedHost}:${port}`;
}
