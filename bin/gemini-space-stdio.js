#!/usr/bin/env node
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

// stdio 的 stdout 只承载 JSON-RPC, 一行杂音就会让客户端解析失败。
// 在加载任何业务模块前把 console 的三个输出通道都改道 stderr;
// 入口用 dynamic import 加载, 避免静态 import 的顶层代码先于改道执行。
const toStderr = (...args) => console.error(...args);
console.log = toStderr;
console.info = toStderr;
console.debug = toStderr;

// 有些 MCP 客户端（如 Gemini 桌面 app）不解析 `env VAR=value cmd` 前缀，
// 因此日志路径由 wrapper 兜底，而不是依赖调用方注入环境变量。
if (!process.env.GEMINI_SPACE_LOG_FILE && process.env.HOME) {
  const logPath = `${process.env.HOME}/Library/Logs/gemini-space-stdio.log`;
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    process.env.GEMINI_SPACE_LOG_FILE = logPath;
  } catch {
    // 建目录失败时退回 stderr，不影响协议。
  }
}

const { runEntrypoint } = await import("./run-entrypoint.js");

await runEntrypoint("../src/stdio-main.ts", "../dist/stdio-main.js");
