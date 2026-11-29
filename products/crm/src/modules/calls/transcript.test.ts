import { describe, expect, it } from "vitest";
import { isPrivateIp, parseTranscript } from "./transcript";

describe("isPrivateIp (SSRF floor)", () => {
  it("blocks private / loopback / link-local / metadata / CGNAT", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254", // cloud metadata
      "100.64.0.1", // CGNAT
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1", // IPv4-mapped loopback
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it("allows public addresses", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2001:4860:4860::8888"]) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });
});

describe("parseTranscript (content-type gate)", () => {
  it("stores plain text and VTT", () => {
    expect(parseTranscript("text/plain; charset=utf-8", "  hello world  ")).toBe("hello world");
    expect(parseTranscript("text/vtt", "WEBVTT\n\n00:00 hi")).toContain("WEBVTT");
  });

  it("extracts text from JSON shapes", () => {
    expect(parseTranscript("application/json", JSON.stringify({ transcript: "hi there" }))).toBe(
      "hi there",
    );
    expect(parseTranscript("application/json", JSON.stringify({ text: "abc" }))).toBe("abc");
    expect(
      parseTranscript("application/json", JSON.stringify({ segments: [{ text: "a" }, { text: "b" }] })),
    ).toBe("a b");
  });

  it("strips HTML to text", () => {
    expect(parseTranscript("text/html", "<p>Hello <b>world</b></p>")).toBe("Hello world");
  });

  it("refuses audio / pdf / binary and unparseable json", () => {
    expect(parseTranscript("audio/mpeg", "ID3....")).toBeNull();
    expect(parseTranscript("application/pdf", "%PDF-1.7")).toBeNull();
    expect(parseTranscript("application/octet-stream", "\x00\x01")).toBeNull();
    expect(parseTranscript("application/json", "not json")).toBeNull();
    expect(parseTranscript("application/json", JSON.stringify({ nope: 1 }))).toBeNull();
    expect(parseTranscript("text/plain", "   ")).toBeNull();
  });
});
