import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readDocument } from "../src/files/read-document.ts";
import { deflatedZip } from "./helpers/zip-fixture.ts";

/**
 * The risk review: a 491 KB DOCX extracted to 203 million
 * characters and took the process down, and a 204 KB PDF took 8.7 s of CPU on
 * the request's thread. A document is now read in a separate process with a
 * heap ceiling and a deadline, its text capped and its credentials redacted
 * there. Heap exhaustion must not abort the process serving requests.
 */

const LIMITS = { maxInputBytes: 25 * 1024 * 1024, maxChars: 10_000_000 };

/** A DOCX whose one paragraph run is `chars` long, deflated to a few kilobytes (by zlib: helpers/zip-fixture.ts). */
async function docx(chars: number, para = 1_000): Promise<Uint8Array> {
  const run = `<w:p><w:r><w:t>${"A".repeat(para)}</w:t></w:r></w:p>`;
  const body = run.repeat(Math.ceil(chars / para));
  return new Uint8Array(
    deflatedZip({
      "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    }),
  );
}

/** A minimal valid PDF, one line of Helvetica per page, with a correct xref table. */
function pdf(lines: string[]): Uint8Array {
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
  return new Uint8Array(Buffer.from(out, "latin1"));
}

describe("readDocument, in a separate process", () => {
  it("reads a text file's bytes and redacts what looks like a credential", async () => {
    const bytes = new TextEncoder().encode("Access\npassword: Tr0ub4dor&3xq\n");
    const result = await readDocument({ bytes }, LIMITS);
    expect(result).toMatchObject({
      file: { kind: "text", mime: null, text: "Access\npassword: [credential removed]\n", truncated: false, hits: [{ kind: "password-assignment", line: 2 }] },
    });
  });

  it("redacts text given inline, and scans a file sent beside it without keeping its text", async () => {
    const result = await readDocument(
      { text: "summary, nothing secret", bytes: new TextEncoder().encode("notes\nghp_aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5\n") },
      { ...LIMITS, keepFileText: false },
    );
    expect(result).toMatchObject({ given: { text: "summary, nothing secret", hits: [] }, file: { text: "", hits: [{ kind: "github-token", line: 2 }] } });
  });

  it("caps the text it keeps and says so", async () => {
    const result = await readDocument({ text: "x".repeat(1_000) }, { ...LIMITS, maxChars: 100 });
    expect(result).toMatchObject({ given: { truncated: true } });
    expect("given" in result && result.given?.text).toHaveLength(100);
  });

  it("comes back unreadable, and the process stays up, when a DOCX expands past the memory ceiling", async () => {
    // Just under the DOCX XML budget (32 MB), so the parser runs and the heap ceiling is what stops it.
    const bomb = await docx(30_000_000);
    expect(bomb.length).toBeLessThan(300_000);
    const result = await readDocument({ bytes: bomb }, { ...LIMITS, maxMemoryMb: 64 });
    expect(result).toEqual({ error: "unreadable", reason: "memory" });
    // The application process survives and can read the next document.
    expect(await readDocument({ text: "still here" }, LIMITS)).toMatchObject({ given: { text: "still here" } });
  }, 60_000);

  it("comes back unreadable when reading takes longer than the deadline", async () => {
    const result = await readDocument({ bytes: await docx(5_000_000) }, { ...LIMITS, timeoutMs: 5 });
    expect(result).toEqual({ error: "unreadable", reason: "timeout" });
  }, 30_000);

  it("reads a PDF a page at a time with pdfPages, each page redacted, under the same limits", async () => {
    const bytes = pdf(["Alpha page words", "password: Tr0ub4dor3xq"]);
    expect(await readDocument({ bytes }, { ...LIMITS, pdfPages: { maxPages: 10 } })).toEqual({
      pdf: {
        pages: [
          { page: 1, text: "Alpha page words", hits: [] },
          { page: 2, text: "password: [credential removed]", hits: [{ kind: "password-assignment", line: 1 }] },
        ],
      },
    });
    expect(await readDocument({ bytes }, { ...LIMITS, pdfPages: { maxPages: 1 } })).toEqual({ pdf: { error: "page_limit" } });
    expect(await readDocument({ bytes: new TextEncoder().encode("not a pdf") }, { ...LIMITS, pdfPages: { maxPages: 1 } })).toEqual({ pdf: { error: "invalid_pdf" } });
    expect(await readDocument({ bytes }, { ...LIMITS, maxInputBytes: 10, pdfPages: { maxPages: 10 } })).toEqual({ error: "document_too_large" });
  }, 30_000);

  it("refuses bytes over the input ceiling before reading them", async () => {
    expect(await readDocument({ bytes: new Uint8Array(11) }, { ...LIMITS, maxInputBytes: 10 })).toEqual({ error: "document_too_large" });
  });

  it("reports a missing reader as crashed, not a timeout or memory failure", async () => {
    expect(await readDocument({ text: "notes" }, { ...LIMITS, workerPath: join(tmpdir(), "missing-reader", "reader.cjs") }))
      .toEqual({ error: "unreadable", reason: "crashed" });
  });

  it("gives the reader none of the caller's environment but its locale, clock, temp directory and path", async () => {
    // The reader parses hostile files: a database URL, a session secret or a store key is no business of it.
    const dir = await mkdtemp(join(tmpdir(), "document-reader-"));
    const workerPath = join(dir, "reader.cjs");
    const planted = { DATABASE_URL: "postgres://app:hunter2@db/app", APP_SECRET: "the-app-secret-0123456789", S3_SECRET_ACCESS_KEY: "the-store-key", NODE_OPTIONS: "--no-warnings" };
    const saved = Object.fromEntries(Object.keys(planted).map((k) => [k, process.env[k]]));
    Object.assign(process.env, planted);
    try {
      await writeFile(workerPath, `
        process.once('message', () => process.send({ given: { kind: 'text', mime: null, text: JSON.stringify(process.env), truncated: false, hits: [] } }));
      `);
      const result = await readDocument({ text: "notes" }, { ...LIMITS, workerPath });
      const env = JSON.parse(("given" in result && result.given?.text) || "null") as Record<string, string>;
      // macOS adds its encoding setting even to a process spawned with env: {}.
      // Permit only that numeric OS value; the planted application secrets
      // below still must not reach the reader on any platform.
      if (process.platform === "darwin" && env.__CF_USER_TEXT_ENCODING !== undefined) {
        expect(env.__CF_USER_TEXT_ENCODING).toMatch(/^0x[0-9a-f]+:(?:0x)?[0-9a-f]+:(?:0x)?[0-9a-f]+$/i);
        delete env.__CF_USER_TEXT_ENCODING;
      }
      expect(Object.keys(env).filter((k) => !["PATH", "TMPDIR", "TZ", "LANG", "LC_ALL", "NODE_ENV"].includes(k))).toEqual([]);
      for (const key of Object.keys(planted)) expect(env).not.toHaveProperty(key);
      expect(env.PATH).toBe(process.env.PATH);
      // And the real reader still runs on what is left.
      expect(await readDocument({ text: "still read" }, LIMITS)).toMatchObject({ given: { text: "still read" } });
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("kills a stuck reader before returning and does not expose its diagnostics", async () => {
    const dir = await mkdtemp(join(tmpdir(), "document-reader-"));
    const workerPath = join(dir, "reader.cjs");
    const pidPath = join(dir, "pid");
    try {
      await writeFile(workerPath, `
        const fs = require('node:fs');
        fs.writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
        process.stderr.write('private document text');
        process.on('message', () => { while (true) {} });
      `);
      expect(await readDocument({ text: "notes" }, { ...LIMITS, workerPath, timeoutMs: 2_000 }))
        .toEqual({ error: "unreadable", reason: "timeout" });
      const pid = Number(await readFile(pidPath, "utf8"));
      expect(() => process.kill(pid, 0)).toThrow();
      expect(await readDocument({ text: "next document" }, LIMITS)).toMatchObject({ given: { text: "next document" } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
