import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { originAllowed } from "@/lib/embed/origins";
import { statusDocument } from "@/lib/embed/status-frame";

const input = {
  slug: "general",
  instanceOrigin: "https://chat.example.test",
  allowedOrigins: [] as string[],
  launcher: {
    title: "Example team", accent: "#8F6295", ink: "#FFFFFF", position: "right" as const,
    copy: { launcherOpenLabel: "Open chat with {title}", launcherCloseLabel: "Close chat with {title}", unreadOneLabel: "1 unread reply", unreadManyLabel: "{count} unread replies", loadFailedLine: "The chat did not load.", loadRetryLabel: "Try again" },
  },
};

describe("the status frame", () => {
  it("embeds the launcher appearance and origins as escaped JSON and nothing user-typed as markup", () => {
    const html = statusDocument({ ...input, allowedOrigins: ["https://www.example.com"], launcher: { ...input.launcher, title: "</script><img src=x onerror=alert(1)>" } });
    expect(html).not.toContain("</script><img");
    expect(html).toContain("\\u003c/script\\u003e\\u003cimg");
    expect(html).toContain('"allowedOrigins":["https://www.example.com"]');
    expect(html).toContain('id="data"');
    expect(html).not.toMatch(/<link|<img|@font-face|<style/);
  });
});

// The inline script's own allowed() must stay in step with originAllowed(): the script is lifted out of the document
// and run against a stub window and document, and each case is a hello from that origin, answered with ready or not.
function statusFrameAnswers(allowedOrigins: string[], instanceOrigin: string, origin: string): boolean {
  const html = statusDocument({ ...input, allowedOrigins, instanceOrigin });
  const data = /<script id="data" type="application\/json">([\s\S]*?)<\/script>/.exec(html)![1]!;
  const script = /<script>([\s\S]*?)<\/script>\s*<\/body>/.exec(html)![1]!;
  const listeners: Record<string, (event: unknown) => void> = {};
  const posted: unknown[] = [];
  const parent = { postMessage: (message: unknown) => posted.push(message) };
  const window = { parent, addEventListener: (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; } };
  const document = { hidden: false, getElementById: () => ({ textContent: data }), addEventListener: () => undefined };
  runInNewContext(script, { window, document, URL, encodeURIComponent, setInterval: () => 0, clearInterval: () => undefined, fetch: () => new Promise(() => undefined) });
  listeners.message!({ source: parent, origin, data: { type: "hello" } });
  return posted.some((message) => (message as { type: string }).type === "ready");
}

describe("the status frame's origin matcher mirrors originAllowed", () => {
  const allowed = ["https://www.example.com", "https://*.shop.example", "http://localhost:3000"];
  const instance = "https://chat.example.com";
  it.each([
    ["an exact match", allowed, instance, "https://www.example.com"],
    ["the instance origin with an empty list", [], instance, "https://chat.example.com"],
    ["a loopback entry", allowed, instance, "http://localhost:3000"],
    ["a wildcard subdomain", allowed, "x", "https://eu.shop.example"],
    ["a deeper wildcard subdomain", allowed, "x", "https://a.b.shop.example"],
    ["the wildcard's apex", allowed, "x", "https://shop.example"],
    ["another scheme under the wildcard", allowed, "x", "http://eu.shop.example"],
    ["another port under the wildcard", allowed, "x", "https://eu.shop.example:8443"],
    ["a trailing slash", allowed, "x", "https://www.example.com/"],
    ["the opaque origin", allowed, "x", "null"],
    ["an empty origin", allowed, "x", ""],
  ])("answers %s the way originAllowed does", (_, list, instanceOrigin, origin) => {
    expect(statusFrameAnswers(list, instanceOrigin, origin)).toBe(originAllowed(origin, list, instanceOrigin));
  });
  it("actually accepts and refuses across the cases, so the mirror is not vacuous", () => {
    expect(statusFrameAnswers(allowed, instance, "https://eu.shop.example")).toBe(true);
    expect(statusFrameAnswers(allowed, instance, "https://shop.example")).toBe(false);
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";

describe("embed.js", () => {
  const source = readFileSync(path.resolve(import.meta.dirname, "../public/embed.js"), "utf8");
  it("accepts messages only from its own frames at the instance origin", () => {
    expect(source).toContain("ev.origin !== origin");
    expect(source).toContain("ev.source !== statusFrame.contentWindow");
  });
});
