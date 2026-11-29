import { describe, expect, it, vi } from "vitest";
import { buildEmbedMessage, postToHost } from "./messages";

const ids = { documentId: "doc_1", recipientId: "rcp_1" };

describe("buildEmbedMessage", () => {
  it("carries ids and nothing else for the three outcome events", () => {
    for (const type of ["corsac:ready", "corsac:signed", "corsac:declined"] as const) {
      expect(buildEmbedMessage(type, ids)).toEqual({
        source: "corsac",
        version: 1,
        type,
        documentId: "doc_1",
        recipientId: "rcp_1",
      });
    }
  });

  it("an error carries a short code and no free text", () => {
    expect(buildEmbedMessage("corsac:error", ids, "http_409")).toMatchObject({ code: "http_409" });
  });

  it("holds no personal data: only the schema's keys exist", () => {
    const keys = Object.keys(buildEmbedMessage("corsac:error", ids, "x")).sort();
    expect(keys).toEqual(["code", "documentId", "recipientId", "source", "type", "version"]);
  });
});

describe("postToHost", () => {
  const message = buildEmbedMessage("corsac:signed", ids);

  it("posts to the allowlisted origin, normalised", () => {
    const parent = { postMessage: vi.fn() };
    expect(postToHost(parent, "https://App.example.com/", message)).toBe(true);
    expect(parent.postMessage).toHaveBeenCalledWith(message, "https://app.example.com");
  });

  it("message to a wrong origin: a wildcard or malformed target sends nothing", () => {
    for (const target of ["*", "", null, undefined, "not a url", "https://*.example.com", "https://x.test/path"]) {
      const parent = { postMessage: vi.fn() };
      expect(postToHost(parent, target, message)).toBe(false);
      expect(parent.postMessage).not.toHaveBeenCalled();
    }
  });

  it("sends nothing without a parent window", () => {
    expect(postToHost(null, "https://app.example.com", message)).toBe(false);
  });
});
