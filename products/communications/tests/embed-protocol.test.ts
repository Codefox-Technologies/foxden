import { describe, expect, it } from "vitest";
import { parseParentMessage } from "@/lib/embed/protocol";

describe("parseParentMessage", () => {
  it("accepts the four parent messages and a well-formed token", () => {
    expect(parseParentMessage({ type: "hello" })).toEqual({ type: "hello" });
    expect(parseParentMessage({ type: "hello", token: "a".repeat(43) })).toEqual({ type: "hello", token: "a".repeat(43) });
    expect(parseParentMessage({ type: "open" })).toEqual({ type: "open" });
    expect(parseParentMessage({ type: "close" })).toEqual({ type: "close" });
    expect(parseParentMessage({ type: "sleep" })).toEqual({ type: "sleep" });
  });
  it("accepts a well-formed ask, trimmed", () => {
    expect(parseParentMessage({ type: "ask", text: "What are your opening hours?" })).toEqual({ type: "ask", text: "What are your opening hours?" });
    expect(parseParentMessage({ type: "ask", text: "  padded question  " })).toEqual({ type: "ask", text: "padded question" });
    expect(parseParentMessage({ type: "ask", text: "x".repeat(500) })).toEqual({ type: "ask", text: "x".repeat(500) });
  });
  it("drops an ask with no usable text", () => {
    expect(parseParentMessage({ type: "ask" })).toBeNull();
    expect(parseParentMessage({ type: "ask", text: "" })).toBeNull();
    expect(parseParentMessage({ type: "ask", text: "   " })).toBeNull();
    expect(parseParentMessage({ type: "ask", text: "x".repeat(501) })).toBeNull();
    expect(parseParentMessage({ type: "ask", text: 42 })).toBeNull();
    expect(parseParentMessage({ type: "ask", text: ["a question"] })).toBeNull();
  });
  it("drops anything else, including a malformed token", () => {
    expect(parseParentMessage(null)).toBeNull();
    expect(parseParentMessage("hello")).toBeNull();
    expect(parseParentMessage({ type: "ready" })).toBeNull();
    expect(parseParentMessage({ type: "hello", token: "short" })).toBeNull();
    expect(parseParentMessage({ type: "hello", token: "has spaces and is long enough to pass length" })).toBeNull();
    expect(parseParentMessage({ type: "hello", token: 42 })).toBeNull();
  });
});
