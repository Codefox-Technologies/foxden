import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

// Document-controlled diagnostics must never reach routine server logs.
for (const method of ["log", "info", "warn", "error", "debug"]) console[method] = () => {};
globalThis.fetch = async () => { throw new Error("External fetching disabled"); };

// The PDF is read by the suite's one extractor (`@codefox/shared/files/extract`); this file only supplies the thread,
// which import.ts bounds with a heap limit and a deadline. Plain Node runs the shared source directly (type
// stripping), the way the shared document reader's own worker runs; the image carries it at packages/shared.
// From the working directory, not from here: under `next start` this file runs as a Turbopack chunk in .next/server,
// where a relative path leads nowhere and every PDF would be refused as invalid.
const extractor = pathToFileURL(`${process.cwd()}/packages/shared/src/files/extract.ts`).href;
let extractPdfPages;
try { ({ extractPdfPages } = await import(/* turbopackIgnore: true */ extractor)); } catch { parentPort.postMessage({ error: "invalid_pdf" }); process.exit(0); }
// The limits are import.ts's contract with the user (50 pages, 200,000 characters); they are the extractor's defaults.
const result = await extractPdfPages(workerData.bytes, { maxPages: 50, maxChars: 200_000 });
parentPort.postMessage(result);
parentPort.close();
