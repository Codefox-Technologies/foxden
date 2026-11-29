import { describe, expect, it } from "vitest";
import { fileToolResult, MCP_INLINE_FILE_MAX_BYTES } from "../src/mcp/file-result.ts";
import { toWireResult } from "../src/mcp/server.ts";

describe("fileToolResult", () => {
  const pdf = new TextEncoder().encode("%PDF-1.7 hello");

  it("leads with text, then attaches the bytes as an embedded resource", () => {
    const r = fileToolResult({ bytes: pdf, mimeType: "application/pdf", fileName: "NDA (signed).pdf", url: "https://sign.test/d/1" }, { documentId: "doc_1" });
    expect(r.content[0]!.type).toBe("text");
    expect(JSON.parse(r.content[0]!.text.split("\n")[0]!)).toEqual(r.structuredContent);
    expect(r.structuredContent).toMatchObject({ documentId: "doc_1", bytes: pdf.length, inline: true, url: "https://sign.test/d/1" });
    expect(r.content).toHaveLength(1);
    expect(r.attachments?.[0]).toEqual({
      type: "resource",
      resource: { uri: "https://sign.test/d/1", mimeType: "application/pdf", blob: Buffer.from(pdf).toString("base64") },
    });
  });

  it("leaves out a file over the inline cap and says so, keeping the link", () => {
    const big = new Uint8Array(MCP_INLINE_FILE_MAX_BYTES + 1);
    const r = fileToolResult({ bytes: big, mimeType: "video/webm", fileName: "rec.webm", url: "https://meet.test/r/1" });
    expect(r.attachments).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ inline: false, url: "https://meet.test/r/1" });
    expect(r.content[0]!.text).toContain("open the url instead");
  });
});

describe("toWireResult", () => {
  it("writes attachments after the text, and leaves a text-only result as it was", () => {
    const r = fileToolResult({ bytes: new Uint8Array([1, 2]), mimeType: "text/csv", fileName: "x.csv" });
    const wire = toWireResult(r);
    expect(wire.content.map((c) => c.type)).toEqual(["text", "resource"]);
    expect(wire).not.toHaveProperty("attachments");
    const plain = { content: [{ type: "text" as const, text: "hi" }] };
    expect(toWireResult(plain)).toEqual(plain);
  });
});
