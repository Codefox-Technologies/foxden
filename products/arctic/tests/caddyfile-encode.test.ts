import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The Caddy edge (tls profile) compresses the app's text responses, and must
 * never compress the two kinds of response a compressor breaks: the noVNC
 * websocket behind /bot-connect/ and the app's live streams (SSE on
 * /api/events, the token-by-token text/plain of /api/meetings/[id]/ask).
 * Read from source with comments stripped, so a commented-out rule does not
 * pass. Syntax is checked by `caddy validate` in arctic-verify.yml.
 */
const caddyfile = readFileSync(new URL("../infra/caddy/Caddyfile", import.meta.url), "utf8")
  .split("\n")
  .map((line) => line.replace(/^\s*#.*$/, "").trimEnd())
  .join("\n");

/** The body of a `<head> {` block, by brace counting. */
function block(head: string): string {
  const start = caddyfile.indexOf(`${head} {`);
  expect(start, `no "${head} {" block`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = caddyfile.indexOf("{", start); i < caddyfile.length; i++) {
    if (caddyfile[i] === "{") depth++;
    else if (caddyfile[i] === "}" && --depth === 0) return caddyfile.slice(caddyfile.indexOf("{", start) + 1, i);
  }
  throw new Error(`unclosed "${head}" block`);
}

const lines = (body: string) =>
  body
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

describe("Caddyfile compression", () => {
  it("requires an administrator session for the console even with the site password gate on", () => {
    const console = block("handle_path /bot-connect/*");
    expect(console).toContain("forward_auth app:3000");
    expect(console).toContain("uri /api/connect/authz");
    expect(console).not.toContain("@ssoGated");
  });
  it("has exactly one encode directive, and it is behind the @compressible matcher", () => {
    const encodes = caddyfile.match(/^\s*encode\b.*$/gm) ?? [];
    expect(encodes.map((l) => l.trim())).toEqual(["encode @compressible {"]);
  });

  it("skips the bot console, websocket upgrades and EventSource requests", () => {
    expect(lines(block("@compressible"))).toEqual([
      "not path /bot-connect/*",
      "not header Upgrade *",
      "not header Accept *text/event-stream*",
    ]);
  });

  it("offers zstd and gzip above a minimum length", () => {
    const body = lines(block("encode @compressible"));
    expect(body).toContain("zstd");
    expect(body).toContain("gzip");
    const min = body.find((l) => l.startsWith("minimum_length "));
    expect(Number(min?.split(/\s+/)[1])).toBeGreaterThanOrEqual(512);
  });

  it("compresses only the listed text types, never a stream", () => {
    const types = lines(block("match")).map((l) => {
      const m = l.match(/^header Content-Type (\S+)$/);
      expect(m, l).not.toBeNull();
      return m![1];
    });
    expect(types).toEqual(
      expect.arrayContaining(["application/json*", "text/html*", "text/css*", "application/javascript*", "image/svg+xml*"]),
    );
    for (const t of types) {
      expect(t, "text/* would cover text/event-stream and text/plain streams").not.toMatch(/^text\/\*?$/);
      expect(t.startsWith("text/event-stream")).toBe(false);
      expect(t.startsWith("text/plain")).toBe(false);
    }
  });
});
