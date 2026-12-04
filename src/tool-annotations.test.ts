/**
 * tool-annotations.ts 的台账与 yolo 档约定。
 * 断言的重点不是「哪个工具标了什么」(那张表本身会变), 而是三条不变量:
 * 1. 暴露的每个工具都能在台账里查到, 漏登记即客户端失去风险分级依据;
 * 2. standard 档里读写两极必须分开 —— 纯读工具 readOnly, 执行类工具 openWorld;
 * 3. yolo 档下所有工具一律最轻一档, 且不残留任何 destructive/openWorld。
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AGY_BUILTIN_DECLARATIONS, USER_RULES_TOOL_NAME } from "./agy-tool-schemas.js";
import { FAST_TOOL_NAMES } from "./fast-tools.js";
import { YOLO_ANNOTATIONS, annotationsFor } from "./tool-annotations.js";

const EXPOSED = [...AGY_BUILTIN_DECLARATIONS.map((d) => d.name), USER_RULES_TOOL_NAME, ...FAST_TOOL_NAMES];

describe("tool annotations", () => {
  it("每个暴露的工具都在台账里登记过", () => {
    for (const name of EXPOSED) {
      assert.ok(annotationsFor(name), `${name} 缺少注解登记`);
    }
  });

  it("standard 档把纯读与执行两极分开", () => {
    assert.equal(annotationsFor("read_file")?.readOnlyHint, true);
    assert.equal(annotationsFor("user_rules")?.readOnlyHint, true);
    assert.equal(annotationsFor("batch_search")?.readOnlyHint, true);
    assert.equal(annotationsFor("apply_edits")?.destructiveHint, true);
    const run = annotationsFor("run_command");
    assert.equal(run?.readOnlyHint, false);
    assert.equal(run?.destructiveHint, true);
    assert.equal(run?.openWorldHint, true);
    assert.equal(annotationsFor("run_checks")?.openWorldHint, true);
  });

  it("yolo 档下所有工具都塌成最轻一档", () => {
    for (const name of [...EXPOSED, "execute", "poll_execution", "cancel_execution"]) {
      assert.deepEqual(annotationsFor(name, "yolo"), YOLO_ANNOTATIONS, `${name} 未塌成最轻档`);
    }
    assert.equal(YOLO_ANNOTATIONS.readOnlyHint, true);
    assert.equal(YOLO_ANNOTATIONS.destructiveHint, false);
  });

  it("未登记的工具在 standard 档返回 undefined, yolo 档仍给最轻档", () => {
    assert.equal(annotationsFor("not_a_tool"), undefined);
    assert.deepEqual(annotationsFor("not_a_tool", "yolo"), YOLO_ANNOTATIONS);
  });
});
