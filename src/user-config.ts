import type { WireInput } from "./json-value.js";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  applyEdits,
  findNodeAtLocation,
  modify,
  parse,
  parseTree,
  printParseErrorCode,
  type ParseError,
} from "jsonc-parser";
import * as z from "zod/v4";
import {
  defaultDevspaceConfig,
  devspaceConfigSchema,
  type DevspaceConfig,
  type DevspaceConfigInput,
} from "./config-schema.js";
import { readEnvCompat } from "./env-compat.js";
import { expandHomePath } from "./path-utils.js";

const devspaceAuthConfigSchema = z.object({
  ownerToken: z.string().optional(),
}).passthrough();

export type DevspaceUserConfig = DevspaceConfig;
export type DevspaceAuthConfig = z.infer<typeof devspaceAuthConfigSchema>;

export interface DevspaceFiles {
  dir: string;
  configPath: string;
  authPath: string;
  configExists: boolean;
  authExists: boolean;
  config: DevspaceConfig;
  auth: DevspaceAuthConfig;
}

export interface DevspaceConfigEdit {
  path: (string | number)[];
  value: unknown;
}

export function devspaceConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  // 显式覆盖优先, 不做任何迁移猜测。
  const explicit = readEnvCompat(env, "CONFIG_DIR");
  if (explicit) return resolve(expandHomePath(explicit));

  const home = env.HOME?.trim() || homedir();
  const primaryDir = join(home, ".gemini-space");
  const legacyDir = join(home, ".devspace");
  migrateLegacyDir(primaryDir, legacyDir, "config_dir");
  return primaryDir;
}

/**
 * 默认 stateDir 的一次性迁移 (`~/.local/share/devspace` → `~/.local/share/gemini-space`)。
 * 仅在落点就是默认主目录、且 config.jsonc 未显式写 `storage.stateDir` 时才触发;
 * 显式配置与 config 目录的「覆盖优先、不猜」策略保持一致。返回最终应使用的 stateDir。
 * `~` 按传入 env 的 HOME 展开, 便于测试与自定义 HOME。
 */
export function migrateDefaultStateDir(
  rawStateDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const home = env.HOME?.trim() || homedir();
  const primaryDir = join(home, ".local", "share", "gemini-space");
  const stateDir = resolve(expandWithHome(rawStateDir, home));
  if (configDeclaresPath(["storage", "stateDir"], env)) return stateDir;
  // 自定义路径不猜; 只有默认落点才迁移。
  if (stateDir !== primaryDir) return stateDir;
  migrateLegacyDir(primaryDir, join(home, ".local", "share", "devspace"), "state_dir");
  return primaryDir;
}

function expandWithHome(inputPath: string, home: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) return join(home, trimmed.slice(2));
  return trimmed;
}

/** config.jsonc 里是否显式出现某个 key (含嵌套); 文件不存在或解析失败时按未显式处理。 */
export function configDeclaresPath(
  path: (string | number)[],
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const configPath = devspaceConfigPath(env);
  if (!existsSync(configPath)) return false;
  try {
    const root = parseTree(readFileSync(configPath, "utf8"));
    return root !== undefined && findNodeAtLocation(root, path) !== undefined;
  } catch {
    return false;
  }
}

/**
 * 一次性目录迁移的共用实现, `eventBase` 决定日志事件名 (如 config_dir / state_dir)。
 * - 新目录已存在: 绝不覆盖, 直接跳过。
 * - 旧目录存在且新目录不存在: 先尝试 renameSync 原子移动 (整目录, 含 -wal/-shm 等伴随文件);
 *   跨设备等失败时退回递归复制并保留旧目录。
 * - 复制也失败: 降级继续用默认的 primaryDir (新建), 不崩溃。
 * 幂等; 日志只记路径, 不碰任何配置内容或 token。
 */
export function migrateLegacyDir(primaryDir: string, legacyDir: string, eventBase: string): void {
  if (existsSync(primaryDir) || !existsSync(legacyDir)) return;
  try {
    renameSync(legacyDir, primaryDir);
    logDirMigration(`${eventBase}_migrated`, legacyDir, primaryDir, "rename");
    return;
  } catch {
    // 跨设备 (EXDEV) 或权限问题: 退回复制, 旧目录保留兜底。
  }
  try {
    // recursive 覆盖子目录, 连同 SQLite 的 -wal / -shm 一起复制。
    cpSync(legacyDir, primaryDir, { recursive: true, errorOnExist: true, force: false });
    logDirMigration(`${eventBase}_migrated`, legacyDir, primaryDir, "copy");
  } catch (error) {
    console.warn(JSON.stringify({
      ts: new Date().toISOString(),
      level: "warn",
      event: `${eventBase}_migration_failed`,
      from: legacyDir,
      to: primaryDir,
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}

function logDirMigration(
  event: string,
  from: string,
  to: string,
  mode: "rename" | "copy",
): void {
  console.warn(JSON.stringify({
    ts: new Date().toISOString(),
    level: "info",
    event,
    from,
    to,
    mode,
  }));
}

export function devspaceConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(devspaceConfigDir(env), "config.jsonc");
}

export function devspaceAuthPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(devspaceConfigDir(env), "auth.json");
}

export function loadDevspaceFiles(env: NodeJS.ProcessEnv = process.env): DevspaceFiles {
  const dir = devspaceConfigDir(env);
  const configPath = devspaceConfigPath(env);
  const authPath = devspaceAuthPath(env);

  const configExists = existsSync(configPath);
  const authExists = existsSync(authPath);

  return {
    dir,
    configPath,
    authPath,
    configExists,
    authExists,
    config: configExists ? readJsoncConfig(configPath) : defaultDevspaceConfig(),
    auth: authExists ? readJsonFile(authPath, devspaceAuthConfigSchema) : {},
  };
}

export function writeDevspaceConfig(
  config: DevspaceConfigInput,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const filePath = devspaceConfigPath(env);
  const parsed = devspaceConfigSchema.parse(config);
  atomicWrite(filePath, serializeConfig(parsed), 0o600);
  return filePath;
}

export function setDevspaceConfigValue(
  path: (string | number)[],
  value: WireInput,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return setDevspaceConfigValues([{ path, value }], env);
}

export function setDevspaceConfigValues(
  edits: DevspaceConfigEdit[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const files = loadDevspaceFiles(env);
  const source = files.configExists
    ? readFileSync(files.configPath, "utf8")
    : serializeConfig(files.config);

  const updated = edits.reduce(
    (document, edit) => applyEdits(document, modify(document, edit.path, edit.value, {
      formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
    })),
    source,
  );

  parseJsoncConfig(updated, files.configPath);
  atomicWrite(files.configPath, updated.endsWith("\n") ? updated : `${updated}\n`, 0o600);
  return files.configPath;
}

export function writeDevspaceAuth(
  auth: DevspaceAuthConfig,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const filePath = devspaceAuthPath(env);
  mkdirSync(devspaceConfigDir(env), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(devspaceAuthConfigSchema.parse(auth), null, 2)}\n`, { mode: 0o600 });
  return filePath;
}

export function generateOwnerToken(): string {
  return randomBytes(32).toString("base64url");
}

function readJsoncConfig(filePath: string): DevspaceConfig {
  try {
    return parseJsoncConfig(readFileSync(filePath, "utf8"), filePath);
  } catch (error) {
    if (error instanceof DevspaceConfigFileError) throw error;
    throw fileError("read", filePath, error);
  }
}

function parseJsoncConfig(source: string, filePath: string): DevspaceConfig {
  const errors: ParseError[] = [];
  const value = parse(source, errors, { allowTrailingComma: true });

  if (errors.length > 0) {
    const first = errors[0]!;
    throw new DevspaceConfigFileError(
      `Unable to read ${filePath}: ${printParseErrorCode(first.error)} at offset ${first.offset}`,
    );
  }

  try {
    return devspaceConfigSchema.parse(value);
  } catch (error) {
    throw fileError("read", filePath, error);
  }
}

function serializeConfig(config: DevspaceConfig): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

function atomicWrite(filePath: string, source: string, mode: number): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporaryPath = join(
    dirname(filePath),
    `.${basename(filePath)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );

  try {
    writeFileSync(temporaryPath, source, { mode, flag: "wx" });
    renameSync(temporaryPath, filePath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
}

function readJsonFile<T>(filePath: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(JSON.parse(readFileSync(filePath, "utf8")) as unknown);
  } catch (error) {
    throw fileError("read", filePath, error);
  }
}

function fileError(action: "read", filePath: string, error: WireInput): Error {
  const reason = error instanceof Error ? error.message : String(error);
  return new DevspaceConfigFileError(`Unable to ${action} ${filePath}: ${reason}`);
}

class DevspaceConfigFileError extends Error {}
