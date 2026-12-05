/**
 * env 变量新旧名兼容层。
 * 新名统一 `GEMINI_SPACE_<SUFFIX>`, 旧名 `DEVSPACE_<SUFFIX>` 继续生效并告警;
 * 个别历史名 (如 `SYNREX_CORE_LISTEN_PORT`) 作为额外旧名传入。
 * 仅记录变量名, 绝不打印取值。
 */

const warned = new Set<string>();

/** 测试用: 清空已告警集合, 便于断言重复告警逻辑。 */
export function resetEnvDeprecationWarnings(): void {
  warned.clear();
}

function warnDeprecated(name: string, replacement: string): void {
  if (warned.has(name)) return;
  warned.add(name);
  // 结构化一行, 与 stdio 旁路日志同形; 走 stderr 不污染 JSON-RPC stdout。
  console.warn(JSON.stringify({
    ts: new Date().toISOString(),
    level: "warn",
    event: "env_deprecated",
    name,
    replacement,
    note: "legacy name still works; rename to the replacement",
  }));
}

/**
 * 读取带新前缀的 env 值: 新名优先; 否则按顺序回退到旧名并各打一条 deprecated 告警。
 * 返回 undefined 表示都没有设置, 交由调用方决定默认值。
 */
export function readEnvCompat(
  env: NodeJS.ProcessEnv,
  suffix: string,
  legacyNames: readonly string[] = [],
): string | undefined {
  const primaryName = `GEMINI_SPACE_${suffix}`;
  const primary = env[primaryName];
  if (primary !== undefined) return primary;
  for (const name of [`DEVSPACE_${suffix}`, ...legacyNames]) {
    const value = env[name];
    if (value !== undefined) {
      warnDeprecated(name, primaryName);
      return value;
    }
  }
  return undefined;
}
