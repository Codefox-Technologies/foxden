import { existsSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearReadCache,
  looksLikeText,
  parsePages,
  READ_MEMORY_MB,
  READ_PARSE_MAX_BYTES,
  READ_QUEUE_MAX,
  READ_TEXT_MAX_CHARS,
  READ_TIMEOUT_MS,
  READ_WORKER,
  reader,
  readFileText,
  safeFileName,
  sniffMime,
  unreadable,
} from "./file-content";

const realRead = reader.read;
afterEach(() => {
  reader.read = realRead;
  clearReadCache();
});

/** A stored file's type, name and words (`file-content.ts`). */

const PDF_HEAD = Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<<>>\nendobj\n", "latin1");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
const EXE = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0xff, 0, 0]);

/** A minimal valid PDF, one line of Helvetica per page, with a correct xref table. */
function twoPagePdf(lines: string[]): Buffer {
  const objects: string[] = [];
  const pageIds = lines.map((_, i) => 4 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${lines.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  lines.forEach((line, i) => {
    const stream = `BT /F1 18 Tf 72 720 Td (${line}) Tj ET`;
    objects[pageIds[i]!] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[i]! + 1} 0 R >>`;
    objects[pageIds[i]! + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

describe("sniffMime: the type comes from the bytes, never the name", () => {
  it("calls a PDF a PDF whatever it was named", async () => {
    expect(await sniffMime(PDF_HEAD, "notes.txt")).toBe("application/pdf");
    expect(await sniffMime(PNG, "report.csv", "text/csv")).toBe("image/png");
  });

  it("refuses to call binary bytes text because the name or the caller says so", async () => {
    expect(await sniffMime(EXE, "rows.csv", "text/csv")).not.toMatch(/^text\//);
    expect(await sniffMime(Buffer.from([1, 2, 0, 3]), "page.html")).toBe("application/octet-stream");
  });

  it("believes a text subtype from the name only for bytes that are text", async () => {
    expect(await sniffMime(Buffer.from("a,b\n1,2\n"), "rows.csv")).toBe("text/csv");
    expect(await sniffMime(Buffer.from("# Hi\n"), "notes.md")).toBe("text/markdown");
    expect(await sniffMime(Buffer.from("plain words"), "x.bin")).toBe("text/plain");
    expect(await sniffMime(Buffer.from("plain words"), "x", "text/csv")).toBe("text/csv");
    expect(await sniffMime(Buffer.from("plain words"), "x", "application/x-msdownload")).toBe("text/plain");
  });

  it("calls JSON JSON only when it parses", async () => {
    expect(await sniffMime(Buffer.from('{"a":1}'), "a.json")).toBe("application/json");
    expect(await sniffMime(Buffer.from("{nope"), "a.json")).toBe("text/plain");
  });

  it("does not read invalid UTF-8 as text", () => {
    expect(looksLikeText(Buffer.from([0xc3, 0x28]))).toBe(false);
    expect(looksLikeText(Buffer.from("héllo"))).toBe(true);
  });
});

describe("safeFileName", () => {
  it("drops any path, control characters and leading dots, and is never empty", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("C:\\Users\\mo\\report.pdf")).toBe("report.pdf");
    expect(safeFileName("bad\r\nname.txt")).toBe("badname.txt");
    expect(safeFileName(".env")).toBe("env");
    expect(safeFileName("")).toBe("file");
    expect(safeFileName(42)).toBe("file");
    expect(safeFileName("x".repeat(400)).length).toBe(255);
  });
});

describe("readFileText", () => {
  it("windows a long text and says where to read on", async () => {
    const text = "abcdefghij".repeat(10);
    const first = await readFileText(Buffer.from(text), "text/plain", { maxChars: 30 });
    expect(first).toMatchObject({ ok: true, text: text.slice(0, 30), totalChars: 100, offset: 0, nextOffset: 30 });
    const last = await readFileText(Buffer.from(text), "text/plain", { offset: 90, maxChars: 30 });
    expect(last).toMatchObject({ ok: true, text: text.slice(90), nextOffset: null });
  });

  it("refuses a binary file with what to do instead", async () => {
    const read = await readFileText(PNG, "image/png", {});
    expect(read).toMatchObject({ ok: false, code: "binary" });
  });

  it("refuses pages on a file that is not a PDF", async () => {
    expect(await readFileText(Buffer.from("x"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", { pages: "1" })).toMatchObject({
      ok: false,
      code: "bad_pages",
    });
  });

  it("reads a real PDF through the shared extractor, whole or a page window at a time", async () => {
    const pdf = twoPagePdf(["Alpha page words", "Bravo page words"]);
    expect(await sniffMime(pdf, "doc")).toBe("application/pdf");
    const whole = await readFileText(pdf, "application/pdf", {});
    expect(whole).toMatchObject({ ok: true, kind: "pdf" });
    expect(whole.ok && "text" in whole && whole.text).toMatch(/Alpha page words[\s\S]*Bravo page words/);
    const second = await readFileText(pdf, "application/pdf", { pages: "2" });
    expect(second).toMatchObject({ ok: true, totalPages: 2, from: 2, to: 2, pages: [{ page: 2, text: "Bravo page words" }] });
    expect(await readFileText(pdf, "application/pdf", { pages: "3" })).toMatchObject({ ok: false, code: "bad_pages" });
  });

  it("refuses past a short line of waiting parses with busy, rather than holding every caller's bytes behind one slow PDF", async () => {
    // Was: an unbounded queue; each waiting read held its file's bytes, and one slow document stalled them all.
    const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    reader.read = async (...a) => {
      await hold;
      return realRead(...a);
    };
    try {
      const held = Array.from({ length: READ_QUEUE_MAX + 1 }, () => readFileText(Buffer.from("not a docx"), DOCX, {}));
      expect(await readFileText(Buffer.from("not a docx"), DOCX, {})).toMatchObject({ ok: false, code: "busy", message: expect.stringMatching(/try again shortly/i) });
      // Text needs no parse, so it is never turned away.
      expect(await readFileText(Buffer.from("plain"), "text/plain", {})).toMatchObject({ ok: true, text: "plain" });
      release();
      // Every one that was let in line is read once the slow one finishes.
      for (const r of await Promise.all(held)) expect(r).not.toMatchObject({ code: "busy" });
    } finally {
      release();
    }
    expect(await readFileText(Buffer.from("not a docx"), DOCX, {})).not.toMatchObject({ code: "busy" });
  }, 30_000);

  it("parses up to twice the shared extractor's default, which it states as a number to keep the parsers out of this process", async () => {
    // Was: the literal 20 MB carried a comment tying it to EXTRACT_MAX_INPUT_BYTES that nothing checked.
    const { EXTRACT_MAX_INPUT_BYTES } = await import("@codefox/shared/files/extract.ts");
    expect(READ_PARSE_MAX_BYTES).toBe(2 * EXTRACT_MAX_INPUT_BYTES);
  });

  it("parses a document in the shared reader's child process, with a heap ceiling and a deadline, never in Admin's own", async () => {
    // Was: extractFileText / extractPdfPages ran in the process serving the console and every sign-in, with no
    // heap limit and no deadline: a zip bomb or a slow PDF took the whole service with it.
    const seen: unknown[] = [];
    reader.read = async (input, opts) => {
      seen.push(opts);
      return { file: { kind: "docx", mime: "x", text: "words", truncated: false, hits: [] } };
    };
    expect(await readFileText(Buffer.from("PK"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", {})).toMatchObject({ ok: true, text: "words" });
    expect(seen[0]).toMatchObject({
      maxInputBytes: READ_PARSE_MAX_BYTES,
      maxChars: READ_TEXT_MAX_CHARS,
      maxMemoryMb: READ_MEMORY_MB,
      timeoutMs: READ_TIMEOUT_MS,
      workerPath: READ_WORKER,
    });
    // Two levels above this app, where a checkout's symlink and the image's /repo/packages/shared both put it.
    expect(existsSync(READ_WORKER)).toBe(true);
    expect(seen[0]).not.toHaveProperty("pdfPages");
    await readFileText(Buffer.from("%PDF"), "application/pdf", { pages: "1" });
    expect(seen[1]).toMatchObject({ pdfPages: { maxPages: expect.any(Number) } });
  });

  it("answers a reader that ran out of memory or time, or a document that expands too far, with what to do instead", async () => {
    const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const answering = (out: Awaited<ReturnType<typeof realRead>>) => {
      reader.read = async () => out;
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      answering({ error: "unreadable", reason: "memory" });
      expect(await readFileText(Buffer.from("PK"), DOCX, {})).toMatchObject({ ok: false, code: "unreadable", message: expect.stringMatching(/more than the 512 MB.*foxden_download_file/) });
      answering({ error: "unreadable", reason: "timeout" });
      expect(await readFileText(Buffer.from("PK"), DOCX, {})).toMatchObject({ ok: false, code: "unreadable", message: expect.stringMatching(/longer than 20 seconds.*foxden_download_file/) });
      answering({ error: "unreadable", reason: "parse", detail: "bad zip" });
      expect(await readFileText(Buffer.from("PK"), DOCX, {})).toMatchObject({ ok: false, code: "unreadable", message: "This file's text could not be read." });
      answering({ error: "document_too_large" });
      expect(await readFileText(Buffer.from("PK"), DOCX, {})).toMatchObject({ ok: false, code: "too_large", message: expect.stringMatching(/expands to more text/) });
      answering({ pdf: { error: "password" } });
      expect(await readFileText(Buffer.from("%PDF"), "application/pdf", { pages: "1" })).toMatchObject({ ok: false, code: "password" });
      answering({ pdf: { error: "page_limit" } });
      expect(await readFileText(Buffer.from("%PDF"), "application/pdf", { pages: "1" })).toMatchObject({ ok: false, code: "bad_pages", message: expect.stringMatching(/offset and max_chars/) });
      reader.read = async () => {
        throw new Error("fork failed");
      };
      expect(await readFileText(Buffer.from("PK"), DOCX, {})).toMatchObject({ ok: false, code: "unreadable" });
    } finally {
      warn.mockRestore();
    }
  });

  it("says when a document's text stops at the reader's cap", async () => {
    reader.read = async () => ({ file: { kind: "docx", mime: "x", text: "abc", truncated: true, hits: [] } });
    expect(await readFileText(Buffer.from("PK"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", {})).toMatchObject({ ok: true, text: "abc", nextOffset: null, cut: true });
  });

  it("says from the type and size alone when a file cannot be read, so its bytes need not be fetched", () => {
    expect(unreadable("image/png", 10, {})).toMatchObject({ code: "binary" });
    expect(unreadable("application/pdf", 60 * 1024 * 1024, {})).toMatchObject({ code: "too_large" });
    expect(unreadable("application/vnd.openxmlformats-officedocument.wordprocessingml.document", 10, { pages: "1" })).toMatchObject({ code: "bad_pages" });
    expect(unreadable("application/pdf", 10, { pages: "1" })).toBeNull();
    expect(unreadable("text/csv", 60 * 1024 * 1024, { pages: "1" })).toBeNull();
  });

  it("reads pages as a model writes them", () => {
    expect(parsePages("3")).toEqual({ from: 3, to: 3 });
    expect(parsePages(" 2 - 5 ")).toEqual({ from: 2, to: 5 });
    expect(parsePages("5-2")).toBeNull();
    expect(parsePages("0")).toBeNull();
    expect(parsePages("1,2")).toBeNull();
  });
});
