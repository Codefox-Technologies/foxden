import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { serveBlob } from "./serve";
import type { BlobStore } from "./store";
import { heldAfterRead } from "./extract";
import { fileView, heldWhenNotScanned, inlineAs, previewable } from "./types";

describe("fileView", () => {
  it("draws what the bytes are, whatever the name says", () => {
    expect(fileView("application/pdf", "brochure.pdf")).toBe("pdf");
    expect(fileView("image/png", "logo.svg")).toBe("image");
    expect(fileView("video/mp4", "talk.mp4")).toBe("video");
    expect(fileView("audio/mpeg", "call.mp3")).toBe("audio");
    // Bytes that are not text never become text, or HTML, by their name.
    expect(fileView("application/octet-stream", "page.html")).toBe("card");
    expect(fileView("application/zip", "notes.md")).toBe("card");
    expect(fileView("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "report.docx")).toBe("card");
  });
  it("lets the name narrow text", () => {
    expect(fileView("text/plain", "lakeside-build.html")).toBe("html");
    expect(fileView("text/plain", "INDEX.HTM")).toBe("html");
    expect(fileView("text/plain", "mark.svg")).toBe("svg");
    expect(fileView("application/xml", "mark.svg")).toBe("svg");
    expect(fileView("text/plain", "README.md")).toBe("markdown");
    expect(fileView("text/plain", "leads.csv")).toBe("csv");
    expect(fileView("text/plain", "leads.tsv")).toBe("csv");
    expect(fileView("text/plain", "config.json")).toBe("json");
    expect(fileView("text/plain", "server.ts")).toBe("text");
    expect(fileView("application/xml", "feed.xml")).toBe("text");
    expect(previewable("text/plain", "notes")).toBe(true);
    expect(previewable("application/octet-stream", "data.bin")).toBe(false);
  });
});

describe("inlineAs", () => {
  it("serves an SVG as an image and text as text, and HTML never inline", () => {
    expect(inlineAs("text/plain", "mark.svg")?.type).toBe("image/svg+xml");
    expect(inlineAs("text/plain", "notes.md")?.type).toBe("text/plain; charset=utf-8");
    expect(inlineAs("image/png", "a.png")?.type).toBe("image/png");
    expect(inlineAs("text/plain", "lakeside-build.html")).toBeNull();
    expect(inlineAs("application/zip", "a.zip")).toBeNull();
  });
});

const store = (bytes: string): BlobStore => ({ read: async () => Readable.from([Buffer.from(bytes)]) }) as unknown as BlobStore;
const blob = (fileName: string, contentType = "text/plain", bytes = "<p>hi</p>") => ({ hash: "h", size: bytes.length, contentType, fileName });
const get = () => new Request("https://library.test/api/files/p/1");

describe("serveBlob's headers", () => {
  it("sends HTML as a sandboxed attachment, never a page at a Library URL", async () => {
    const res = await serveBlob(store("<p>hi</p>"), blob("lakeside-build.html"), get());
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(await res.text()).toBe("<p>hi</p>");
  });
  it("sends an SVG inline as an image that runs no script and loads nothing", async () => {
    const res = await serveBlob(store("<svg/>"), blob("mark.svg", "application/xml", "<svg/>"), get());
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(res.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/; sandbox$/);
    expect(csp).not.toContain("script-src");
  });
  it("sends text inline as UTF-8 text, and anything as an attachment when asked", async () => {
    const res = await serveBlob(store("a,b"), blob("leads.csv", "text/plain", "a,b"), get());
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    const down = await serveBlob(store("<svg/>"), blob("mark.svg"), get(), { download: true });
    expect(down.headers.get("content-type")).toBe("application/octet-stream");
    expect(down.headers.get("content-disposition")).toMatch(/^attachment;/);
  });
  it("keeps the byte ranges a capped text read asks for", async () => {
    const res = await serveBlob(store("abc"), blob("notes.txt", "text/plain", "abcdef"), new Request("https://library.test/x", { headers: { range: "bytes=0-2" } }));
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 0-2/6");
  });
});

describe("what a file's read holds back (owner, 19 Nov 2026)", () => {
  const notScanned = (reason: "unsupported-type" | "too-large" | "no-text-layer") => ({ status: "not-scanned" as const, reason });
  it("never holds a picture or a film for not being scanned, whatever its size", () => {
    expect(heldAfterRead(notScanned("unsupported-type"), "image/png", false)).toBe(false);
    expect(heldAfterRead(notScanned("unsupported-type"), "image/heic", false)).toBe(false);
    expect(heldAfterRead(notScanned("too-large"), "video/mp4", false)).toBe(false);
    expect(heldAfterRead(notScanned("too-large"), "image/jpeg", false)).toBe(false);
  });
  it("still holds anything else Vulpes could not read, and anything holding a credential", () => {
    expect(heldAfterRead(notScanned("unsupported-type"), "application/zip", false)).toBe(true);
    expect(heldAfterRead(notScanned("no-text-layer"), "application/pdf", false)).toBe(true);
    expect(heldAfterRead(notScanned("too-large"), "text/plain", false)).toBe(true);
    expect(heldAfterRead({ status: "scanned", text: "[removed]", hits: [{ kind: "github-token", line: 1 }] }, "text/plain", false)).toBe(true);
    expect(heldAfterRead({ status: "scanned", text: "Plain.", hits: [] }, "application/pdf", true)).toBe(true);
    expect(heldAfterRead({ status: "scanned", text: "Plain.", hits: [] }, "text/plain", false)).toBe(false);
  });
  it("reads an SVG as text, never as a picture", () => {
    expect(heldWhenNotScanned("image/svg+xml")).toBe(true);
    expect(heldWhenNotScanned("application/xml")).toBe(true);
  });
});
