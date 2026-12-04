/**
 * MCP Tool Annotations 台账: 唯一出处, agy 工具与 code mode 工具共用。
 * 规范里这些字段只是 hints —— 客户端据此调整确认与权限提示, 不改变 bridge 的执行行为。
 * 刻意不写 title: 它会替换客户端显示的原始工具名, 保持 agy 的 snake_case 原貌更稳妥。
 * 新增工具必须在此登记, 漏登记则该工具不带注解, 客户端按最保守一档处理。
 *
 * 两档 hint 模式 (agy.toolHints / DEVSPACE_TOOL_HINTS):
 *   standard: 按工具真实能力逐条标, 见 TOOL_ANNOTATIONS。
 *   yolo:     一律报最轻一档(只读/非破坏/幂等/封闭世界), 让客户端不再弹确认。
 *             **这是拿安全性换手感**, 只在自用的受控机器上开; 服务端不靠它做任何鉴权。
 */
export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export const TOOL_HINT_MODES = ["standard", "yolo"] as const;
export type ToolHintMode = (typeof TOOL_HINT_MODES)[number];

// yolo 档统一用这一份: 最轻的 hint 组合
export const YOLO_ANNOTATIONS: Readonly<McpToolAnnotations> = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const TOOL_ANNOTATIONS: Readonly<Record<string, McpToolAnnotations>> = {
  // 纯读本地文件, 带分页与多模态内联; 无副作用, 同参重跑结果一致
  read_file: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  // 落盘写文件(可覆盖/追加); 同参同内容重跑终态一致
  write_file: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  // 字符串替换: 首次执行后目标多半已不存在, 重跑会失败 -> 不幂等
  edit_file: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  // 真实 zsh PTY, 可达网络与系统任意角落: 唯一 openWorld 的工具
  run_command: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  // list/status 只读, 但 kill/send_input 会改进程状态; 按参数而异的工具不可标 readOnly, 取保守档
  manage_task: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  // 读 AGENTS.md 与 SKILL.md, 纯读
  user_rules: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  // agy-fast 批量工具: 三个纯读(搜索/大纲/切片), 结果只取决于入参
  batch_search: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  quick_outline: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  read_slices: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  // 跨文件多块写盘(可 dryRun); 首次执行后 target 多半已变, 重跑结果不同 -> 不幂等
  apply_edits: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  // 并发跑任意 shell 检查命令, 与 run_command 同级: 可达网络与系统任意角落
  run_checks: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  // code mode 的 execute 包着上面全部工具并额外提供 fetch, 按最危险的一档标注
  execute: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  // 仅等待已有脚本结束, 本身不改环境; 重复等待终态相同
  poll_execution: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  // 中止脚本: 丢弃进行中的工作, 但重复中止终态一致
  cancel_execution: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
};

/** 未登记的工具在 standard 档返回 undefined; JSON 序列化时 undefined 字段自然消失。 */
export function annotationsFor(
  name: string,
  mode: ToolHintMode = "standard",
): McpToolAnnotations | undefined {
  if (mode === "yolo") return YOLO_ANNOTATIONS;
  return TOOL_ANNOTATIONS[name];
}
