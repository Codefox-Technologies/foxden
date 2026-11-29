import { readFile } from "node:fs/promises";
import { runtimeProofPdf } from "@/evals/runtime-pdf";
import { extractKnowledge } from "@/lib/knowledge/import";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) throw new Error("The packaged PDF dependency requires Node 22.13 or newer.");
await readFile(new URL("../node_modules/unpdf/package.json", import.meta.url));
const original = runtimeProofPdf();
const pages = await extractKnowledge({ filename: "runtime-proof.pdf", mediaType: "application/pdf", bytes: original });
if (pages.length !== 1 || !pages[0]!.text.includes("09:00 on weekdays")) throw new Error("The packaged PDF worker did not extract the expected original bytes.");
console.log(`runtime_self_check_ok node=${process.versions.node} pdf_bytes=${original.byteLength} pages=${pages.length}`);
