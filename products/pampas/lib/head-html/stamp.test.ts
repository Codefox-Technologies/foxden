import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ db: {} }));

import { cspExtras } from "./service";
import { HEAD_HTML_MAX_BYTES, headHtmlWithinLimit, stampScriptNonces } from "./stamp";

describe("stampScriptNonces", () => {
  it("stamps inline and src scripts while leaving non-script markup intact", () => {
    expect(stampScriptNonces(
      '<meta name="theme-color" content="#fff"><script>window.ready = true</script><script src="https://cdn.example/widget.js"></script>',
      "nonce123",
    )).toBe(
      '<meta name="theme-color" content="#fff"><script nonce="nonce123">window.ready = true</script><script src="https://cdn.example/widget.js" nonce="nonce123"></script>',
    );
  });

  it("stamps nested scripts and replaces an owner-supplied nonce", () => {
    expect(stampScriptNonces(
      '<div data-shell="yes"><span>Keep me</span><script nonce="old">run()</script></div>',
      "fresh",
    )).toBe(
      '<div data-shell="yes"><span>Keep me</span><script nonce="fresh">run()</script></div>',
    );
  });

  it("round-trips malformed owner HTML through parse5's error-tolerant tree", () => {
    const stamped = stampScriptNonces("<section><b>open<script>run()</script>", "n");
    expect(stamped).toBe("<section><b>open<script nonce=\"n\">run()</script></b></section>");
  });

  it("exports and enforces the exact upstream UTF-8 byte cap", () => {
    expect(HEAD_HTML_MAX_BYTES).toBe(32_768);
    expect(headHtmlWithinLimit("x".repeat(HEAD_HTML_MAX_BYTES))).toBe(true);
    expect(headHtmlWithinLimit("x".repeat(HEAD_HTML_MAX_BYTES + 1))).toBe(false);
    expect(headHtmlWithinLimit("é".repeat(HEAD_HTML_MAX_BYTES / 2 + 1))).toBe(false);
  });
});

describe("cspExtras", () => {
  it("joins every configured host into each widened directive shape", () => {
    expect(cspExtras(["https://cdn.example", "https://events.example"])).toEqual({
      script: " https://cdn.example https://events.example",
      connect: " https://cdn.example https://events.example",
      img: " https://cdn.example https://events.example",
    });
    expect(cspExtras([])).toEqual({ script: "", connect: "", img: "" });
  });
});
