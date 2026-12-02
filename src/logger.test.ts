import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { commandPreview, requestIp, textPreview, type TrustProxyMode } from "./logger.js";

async function observedIps(trustProxy: TrustProxyMode): Promise<{ reqIp: string; logged: string }> {
  const app = express();

  if (trustProxy) app.set("trust proxy", trustProxy);
  app.get("/", (req, res) => {
    res.json({ reqIp: req.ip, logged: requestIp(req, trustProxy) });
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));

  try {
    // SAFETY: The surrounding checks or construction already match this type.
    const { port } = server.address() as AddressInfo;

    // The client supplies the leftmost hop and a CF header; the local proxy appends the real peer.
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      headers: {
        "cf-connecting-ip": "192.0.2.99",
        "x-forwarded-for": "198.51.100.66, 203.0.113.7",
      },
    });

    // SAFETY: The surrounding checks or construction already match this type.
    return await response.json() as { reqIp: string; logged: string };
  } finally {
    server.close();
  }
}

test("disabled trust proxy ignores forwarding headers", async () => {
  assert.deepEqual(await observedIps(false), { reqIp: "127.0.0.1", logged: "127.0.0.1" });
});

test("loopback trust proxy uses the hop appended by the local proxy", async () => {
  assert.deepEqual(await observedIps("loopback"), { reqIp: "203.0.113.7", logged: "203.0.113.7" });
});

test("full trust proxy accepts client-supplied forwarding headers", async () => {
  assert.deepEqual(await observedIps(true), { reqIp: "198.51.100.66", logged: "192.0.2.99" });
});

test("textPreview collapses whitespace and truncates", () => {
  assert.equal(textPreview("  a\n\n b\tc  "), "a b c");
  assert.equal(textPreview("x".repeat(300)), `${"x".repeat(197)}...`);
  assert.equal(commandPreview("a".repeat(200)).length, 120);
});
