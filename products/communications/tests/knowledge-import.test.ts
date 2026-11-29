import { describe, expect, it, vi } from "vitest";
import { extractKnowledge, chunkKnowledge } from "@/lib/knowledge/import";
import { textPdf } from "./helpers/pdf";
const txt = (text: string) => ({ filename: "hours.txt", mediaType: "text/plain", bytes: new TextEncoder().encode(text) });
const pdf = (bytes: Uint8Array) => ({ filename: "hours.pdf", mediaType: "application/pdf", bytes });
// A real PDF here starts a worker thread and loads PDF.js, and extractPdf gives
// itself 20 seconds before it answers "PDF extraction exceeded the 20-second
// limit." Vitest's default budget is 5, so under a loaded suite the runner killed
// the test before the code under test could reach its own deadline — an opaque
// timeout instead of the AppError this file is here to check. The budget has to
// outlive the deadline it exercises.
describe("bounded knowledge extraction", { timeout: 30_000 }, () => {
  it("extracts our real PDF with page attribution", async () => {
    expect(await extractKnowledge(pdf(textPdf(["Desk opens weekdays", "Second page information"])))).toEqual([
      { page: 1, text: "Desk opens weekdays" }, { page: 2, text: "Second page information" },
    ]);
  });
  it("accepts text exactly at the extraction limit", async () => {
    const pages = await extractKnowledge(pdf(textPdf(Array(50).fill("x".repeat(4000)))));
    expect(pages.reduce((sum, page) => sum + page.text.length, 0)).toBe(200_000);
    expect((await extractKnowledge(txt("x".repeat(200_000))))[0].text.length).toBe(200_000);
  });
  it("preserves plain text and creates deterministic overlapping chunks", async () => {
    const text = "a".repeat(2400);
    const pages = await extractKnowledge(txt(text));
    expect(chunkKnowledge(pages).map((chunk) => chunk.text.length)).toEqual([1200, 1200, 300]);
    expect(chunkKnowledge(pages)).toEqual(chunkKnowledge(pages));
    expect(await extractKnowledge({ ...txt("# Title"), filename: "help.md", mediaType: "text/markdown" })).toEqual([{ page: null, text: "# Title" }]);
  });
  it.each([
    ["empty", txt("  ")], ["binary", txt("hello\u0000world")],
    ["invalid UTF8", { ...txt(""), bytes: new Uint8Array([0xc3, 0x28]) }],
    ["type mismatch", { ...txt("text"), filename: "file.pdf" }],
    ["unsupported", { ...txt("text"), filename: "file.html", mediaType: "text/html" }],
    ["original cap", { ...txt(""), bytes: new Uint8Array(5 * 1024 * 1024 + 1) }],
    ["text cap", txt("x".repeat(200001))],
    ["malformed PDF", pdf(new TextEncoder().encode("%PDF-1.4\ninvalid"))],
    ["no readable PDF text", pdf(textPdf([""], false, true))],
    ["password PDF", pdf(textPdf(["Secret"], true))],
    ["page cap", pdf(textPdf(Array(51).fill("Page")))],
    ["PDF text cap", pdf(textPdf(Array(50).fill("x".repeat(4100))))],
  ])("rejects %s with an AppError", async (_name, input) => {
    await expect(extractKnowledge(input)).rejects.toMatchObject({ name: "AppError", status: 400 });
  });
});


describe("PDF worker lifecycle", () => {
  it("terminates stalled and failed workers without exposing parser errors", async () => {
    const { EventEmitter } = await import("node:events");
    const terminate = vi.fn(async () => 0);
    let worker: InstanceType<typeof EventEmitter>;
    let limits: unknown;
    class FakeWorker extends EventEmitter {
      stdout = { resume() {} };
      stderr = { resume() {} };
      terminate = terminate;
      constructor(_path: string, options: unknown) { super(); worker = this; limits = options; }
    }
    vi.resetModules();
    vi.doMock("node:worker_threads", () => ({ Worker: FakeWorker }));
    vi.useFakeTimers();
    try {
      const { extractKnowledge: extract } = await import("@/lib/knowledge/import");
      const stalled = expect(extract(pdf(textPdf()))).rejects.toMatchObject({ status: 400, message: expect.stringContaining("20-second") });
      await vi.advanceTimersByTimeAsync(20_000);
      await stalled;
      expect(limits).toMatchObject({ resourceLimits: { maxOldGenerationSizeMb: 128 } });
      expect(terminate).toHaveBeenCalledTimes(1);
      const failed = expect(extract(pdf(textPdf()))).rejects.toMatchObject({ status: 400, message: "PDF could not be read within the extraction limits." });
      worker!.emit("error", new Error("SECRET DOCUMENT BODY"));
      await failed;
      expect(terminate).toHaveBeenCalledTimes(2);
      const success = extract(pdf(textPdf()));
      worker!.emit("message", { pages: [{ page: 1, text: "Readable" }] });
      expect(await success).toEqual([{ page: 1, text: "Readable" }]);
      expect(terminate).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
      vi.doUnmock("node:worker_threads");
      vi.resetModules();
    }
  });
});
