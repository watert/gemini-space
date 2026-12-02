/**
 * parseToolHintArgs: stdio 入口与 `serve` 共用的 hint 开关键解析。
 * 契约要点 —— 开关必须显式生效(--yolo/--no-yolo), 打错的参数必须报出来而不是静默丢掉,
 * 因为 Gemini 桌面端把整条启动命令塞在一个输入框里, 静默失效最难排查。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseToolHintArgs } from "./config.js";

describe("parseToolHintArgs", () => {
  it("无参数时什么都不决定, 交给 env 与配置文件", () => {
    assert.deepEqual(parseToolHintArgs([]), { hints: undefined, errors: [], help: false });
  });

  it("--yolo / --no-yolo 互为一对开关", () => {
    assert.equal(parseToolHintArgs(["--yolo"]).hints, "yolo");
    assert.equal(parseToolHintArgs(["--no-yolo"]).hints, "standard");
  });

  it("--tool-hints=<mode> 支持两档, 非法值进 errors", () => {
    assert.equal(parseToolHintArgs(["--tool-hints=yolo"]).hints, "yolo");
    assert.equal(parseToolHintArgs(["--tool-hints=standard"]).hints, "standard");
    assert.equal(parseToolHintArgs(["--tool-hints=YOLO"]).hints, "yolo");
    const bad = parseToolHintArgs(["--tool-hints=bogus"]);
    assert.equal(bad.hints, undefined);
    assert.equal(bad.errors.length, 1);
    assert.match(bad.errors[0], /invalid --tool-hints value: bogus/);
    assert.match(parseToolHintArgs(["--tool-hints="]).errors[0], /\(empty\)/);
  });

  it("打错的参数不静默吞掉, 但不影响同批里的合法开关", () => {
    const parsed = parseToolHintArgs(["--yoloo", "--yolo"]);
    assert.equal(parsed.hints, "yolo");
    assert.deepEqual(parsed.errors, ["unknown argument: --yoloo"]);
  });

  it("-h / --help 只要求打印用法", () => {
    assert.equal(parseToolHintArgs(["--help"]).help, true);
    assert.equal(parseToolHintArgs(["-h"]).help, true);
    assert.equal(parseToolHintArgs(["--yolo"]).help, false);
  });
});
