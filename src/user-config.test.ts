/**
 * 配置目录解析: 默认落到 ~/.gemini-space, 并把旧的 ~/.devspace 安全迁移过来。
 * 全部用临时 HOME, 绝不触碰真实用户目录。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { readEnvCompat, resetEnvDeprecationWarnings } from "./env-compat.js";
import { loadConfig } from "./config.js";
import { devspaceConfigDir, loadDevspaceFiles } from "./user-config.js";

const roots: string[] = [];

function makeHome(): { home: string; primary: string; legacy: string } {
  const home = mkdtempSync(join(tmpdir(), "gemini-space-home-"));
  roots.push(home);
  return { home, primary: join(home, ".gemini-space"), legacy: join(home, ".devspace") };
}

function writeConfig(dir: string, modelId: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.jsonc"), JSON.stringify({ agy: { modelId } }));
}

function captureWarn<T>(fn: () => T): { value: T; lines: string[] } {
  const original = console.warn;
  const lines: string[] = [];
  console.warn = (...args: unknown[]) => {
    lines.push(args.map((arg) => (typeof arg === "string" ? arg : String(arg))).join(" "));
  };
  try {
    return { value: fn(), lines };
  } finally {
    console.warn = original;
  }
}

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("配置目录解析与迁移", () => {
  it("新旧目录都不存在时按默认位置返回 ~/.gemini-space, 不预先创建", () => {
    const { home, primary } = makeHome();
    assert.equal(devspaceConfigDir({ HOME: home }), primary);
    assert.equal(existsSync(primary), false);
  });

  it("旧目录存在、新目录不存在时迁移过去 (config + auth 都在)", () => {
    resetEnvDeprecationWarnings();
    const { home, primary, legacy } = makeHome();
    writeConfig(legacy, "old-model");
    writeFileSync(join(legacy, "auth.json"), JSON.stringify({ ownerToken: "x" }));

    const files = captureWarn(() => loadDevspaceFiles({ HOME: home })).value;

    assert.equal(files.dir, primary);
    assert.equal(files.configExists, true);
    assert.equal(files.authExists, true);
    assert.equal(files.config.agy.modelId, "old-model");
    assert.equal(files.auth.ownerToken, "x");
    assert.equal(existsSync(legacy), false, "rename 迁移后旧目录应消失");
  });

  it("新目录已存在时绝不覆盖, 旧目录保持原样", () => {
    resetEnvDeprecationWarnings();
    const { home, primary, legacy } = makeHome();
    writeConfig(primary, "new-model");
    writeConfig(legacy, "old-model");

    const files = captureWarn(() => loadDevspaceFiles({ HOME: home })).value;

    assert.equal(files.config.agy.modelId, "new-model");
    assert.equal(existsSync(legacy), true);
    assert.match(readFileSync(join(legacy, "config.jsonc"), "utf8"), /old-model/);
  });

  it("重复解析不重复迁移; 迁移日志只记路径", () => {
    resetEnvDeprecationWarnings();
    const { home, legacy } = makeHome();
    writeConfig(legacy, "old-model");

    captureWarn(() => loadDevspaceFiles({ HOME: home }));
    const second = captureWarn(() => devspaceConfigDir({ HOME: home }));
    assert.match(second.value, /\.gemini-space$/);
    assert.equal(second.lines.filter((line) => line.includes("config_dir_migrated")).length, 0);
  });

  it("旧 env 名 DEVSPACE_CONFIG_DIR 仍生效并告警, 新名优先且不再告警", () => {
    resetEnvDeprecationWarnings();
    const custom = join(makeHome().home, "custom-dir");
    const legacyRun = captureWarn(() => devspaceConfigDir({ DEVSPACE_CONFIG_DIR: custom }));
    assert.equal(legacyRun.value, custom);
    assert.equal(legacyRun.lines.length, 1);
    assert.match(legacyRun.lines[0], /"event":"env_deprecated"/);
    assert.match(legacyRun.lines[0], /DEVSPACE_CONFIG_DIR/);

    resetEnvDeprecationWarnings();
    const newRun = captureWarn(() => devspaceConfigDir({
      GEMINI_SPACE_CONFIG_DIR: custom,
      DEVSPACE_CONFIG_DIR: "/should/be/ignored",
    }));
    assert.equal(newRun.value, custom);
    assert.equal(newRun.lines.length, 0);
  });

  it("readEnvCompat 认得历史名 SYNREX_CORE_LISTEN_PORT 并只告警一次", () => {
    resetEnvDeprecationWarnings();
    const run = captureWarn(() => [
      readEnvCompat({ SYNREX_CORE_LISTEN_PORT: "7676" }, "LISTEN_PORT", ["SYNREX_CORE_LISTEN_PORT"]),
      readEnvCompat({ SYNREX_CORE_LISTEN_PORT: "7676" }, "LISTEN_PORT", ["SYNREX_CORE_LISTEN_PORT"]),
    ]);
    assert.deepEqual(run.value, ["7676", "7676"]);
    assert.equal(run.lines.length, 1);
    assert.match(run.lines[0], /SYNREX_CORE_LISTEN_PORT/);
  });

  it("旧 stateDir 存在→迁移, 连同 SQLite 的 -wal / -shm 伴随文件", () => {
    resetEnvDeprecationWarnings();
    const { home } = makeHome();
    const legacyState = join(home, ".local", "share", "devspace");
    mkdirSync(legacyState, { recursive: true });
    for (const name of ["x.sqlite", "x.sqlite-wal", "x.sqlite-shm"]) {
      writeFileSync(join(legacyState, name), "x");
    }

    const run = captureWarn(() => loadConfig({
      HOME: home,
      GEMINI_SPACE_OAUTH_OWNER_TOKEN: "z".repeat(20),
    }));

    const primaryState = join(home, ".local", "share", "gemini-space");
    assert.equal(run.value.stateDir, primaryState);
    for (const name of ["x.sqlite", "x.sqlite-wal", "x.sqlite-shm"]) {
      assert.equal(existsSync(join(primaryState, name)), true, `${name} 应随之迁移`);
    }
    assert.equal(existsSync(legacyState), false, "rename 迁移后旧 stateDir 应消失");
    assert.equal(run.lines.filter((line) => line.includes("state_dir_migrated")).length, 1);
  });

  it("新 stateDir 已存在→绝不覆盖, 旧目录保持原样", () => {
    resetEnvDeprecationWarnings();
    const { home } = makeHome();
    const primaryState = join(home, ".local", "share", "gemini-space");
    const legacyState = join(home, ".local", "share", "devspace");
    mkdirSync(primaryState, { recursive: true });
    mkdirSync(legacyState, { recursive: true });
    writeFileSync(join(primaryState, "x.sqlite"), "new");
    writeFileSync(join(legacyState, "x.sqlite"), "old");

    const run = captureWarn(() => loadConfig({
      HOME: home,
      GEMINI_SPACE_OAUTH_OWNER_TOKEN: "z".repeat(20),
    }));

    assert.equal(run.value.stateDir, primaryState);
    assert.equal(readFileSync(join(primaryState, "x.sqlite"), "utf8"), "new");
    assert.equal(existsSync(join(legacyState, "x.sqlite")), true);
    assert.equal(readFileSync(join(legacyState, "x.sqlite"), "utf8"), "old");
  });

  it("config 显式写 storage.stateDir→不迁移, 用配置路径", () => {
    resetEnvDeprecationWarnings();
    const { home } = makeHome();
    const configDir = join(home, ".gemini-space");
    const customState = join(home, "custom-state");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "config.jsonc"), JSON.stringify({ storage: { stateDir: customState } }));
    const legacyState = join(home, ".local", "share", "devspace");
    mkdirSync(legacyState, { recursive: true });
    writeFileSync(join(legacyState, "x.sqlite"), "x");

    const run = captureWarn(() => loadConfig({
      HOME: home,
      GEMINI_SPACE_OAUTH_OWNER_TOKEN: "z".repeat(20),
    }));

    assert.equal(run.value.stateDir, customState);
    assert.equal(existsSync(legacyState), true);
    assert.equal(existsSync(join(home, ".local", "share", "gemini-space")), false);
    assert.equal(run.lines.filter((line) => line.includes("state_dir_migrated")).length, 0);
  });

  it("新旧 stateDir 都缺省→返回默认路径, 不预先创建", () => {
    resetEnvDeprecationWarnings();
    const { home } = makeHome();
    const run = captureWarn(() => loadConfig({
      HOME: home,
      GEMINI_SPACE_OAUTH_OWNER_TOKEN: "z".repeat(20),
    }));
    assert.equal(run.value.stateDir, join(home, ".local", "share", "gemini-space"));
    assert.equal(existsSync(run.value.stateDir), false);
  });
});
