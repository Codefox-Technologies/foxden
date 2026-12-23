import { runtimeProofPdf } from "@/evals/runtime-pdf";
import { extractKnowledge } from "@/lib/knowledge/import";

const original = runtimeProofPdf();
const pages = await extractKnowledge({ filename: "runtime-proof.pdf", mediaType: "application/pdf", bytes: original });
if (pages.length !== 1 || !pages[0]!.text.includes("09:00 on weekdays")) throw new Error("The packaged document reader did not extract the expected original bytes.");
console.log(`runtime_self_check_ok node=${process.versions.node} pdf_bytes=${original.byteLength} pages=${pages.length}`);
