import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// `gemini-space stdio` 必须真的转发到 stdio 入口: stdout 只有 JSON-RPC,
// 且子命令本身要从 argv 里摘掉, 否则 stdio-main 会把 "stdio" 记成未知参数。
test("gemini-space stdio forwards to the stdio entry", async () => {
  const home = mkdtempSync(join(tmpdir(), "gemini-space-cli-stdio-"));
  const cli = fileURLToPath(new URL("../bin/gemini-space.js", import.meta.url));
  const child = spawn(process.execPath, [cli, "stdio", "--yolo"], {
    env: { ...process.env, HOME: home, GEMINI_SPACE_LOG_FILE: join(home, "stdio.log") },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const stdoutLines: string[] = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    stdoutLines.push(...lines.filter(Boolean));
  });
  // stderr 只用于诊断, 丢弃即可; 但要挂监听避免管道写满卡住子进程。
  child.stderr.resume();

  const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
  try {
    child.stdin.write(`${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "cli-stdio-test", version: "1" },
      },
    })}\n`);

    await new Promise<void>((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`exited with ${code}`))));
      const poll = setInterval(() => {
        if (stdoutLines.length > 0) {
          clearInterval(poll);
          child.stdin.end();
          child.kill("SIGTERM");
        }
      }, 50);
      child.on("exit", () => clearInterval(poll));
    });

    assert.equal(stdoutLines.length, 1, "stdout 应只有一行 initialize 响应");
    const response = JSON.parse(stdoutLines[0]) as {
      id: number;
      result?: { serverInfo?: { name?: string } };
    };
    assert.equal(response.id, 1);
    assert.equal(response.result?.serverInfo?.name, "gemini-space");
  } finally {
    clearTimeout(timer);
    child.kill("SIGKILL");
  }
});
