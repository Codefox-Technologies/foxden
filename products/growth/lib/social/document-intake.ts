import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { DOCUMENT_MAX_BYTES, DOCUMENT_REFUSE } from "./document-limits";
import { keepDocument, type DocumentView } from "./documents";
import { INTAKE_DEADLINE_MS, intakeSeams, type StreamedAnswer } from "./video-intake";

/**
 * The same rules as a video's (`./video-intake.ts`): the outbound guard, no redirect followed, `application/pdf`, a
 * stated length within the largest and never more than it.
 */

export const DOCUMENT_INTAKE_REFUSE = {
  address: "Give the PDF's https address.",
  notPublic: "That address cannot be reached from here: it is not a public https address.",
  redirect: "That address sends elsewhere (a redirect): give the PDF's own address.",
  status: (n: number) => `That address answered ${n}, not the PDF.`,
  type: (t: string) => `That address gives ${t || "something with no type"}, not a PDF (application/pdf).`,
  length: "That address does not say how large the PDF is, so it cannot be taken. Download it and upload it on the post instead.",
  short: "That address did not send the whole PDF: nothing was kept. Try again.",
  base64: "Give the PDF as base64, or a foxden-file:<id> handle.",
  oneWay: "Give the PDF's bytes (content_base64) or its address (url), not both.",
} as const;

export async function uploadDocumentBytes(db: Db, by: User, input: { name?: string; base64: string }): Promise<Refused | DocumentView> {
  const b64 = input.base64.replace(/^data:application\/pdf;base64,/, "").replace(/\s+/g, "");
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return { error: DOCUMENT_INTAKE_REFUSE.base64 };
  return keepDocument(db, by, { name: input.name, bytes: Buffer.from(b64, "base64") });
}

export async function uploadDocumentFromUrl(db: Db, by: User, input: { url: string; name?: string }): Promise<Refused | DocumentView> {
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    return { error: DOCUMENT_INTAKE_REFUSE.address };
  }
  if (url.protocol !== "https:" || url.username || url.password) return { error: DOCUMENT_INTAKE_REFUSE.address };
  const { fetcher, precheck, deadlineMs = INTAKE_DEADLINE_MS } = intakeSeams();
  if (!(await precheck(url.hostname))) return { error: DOCUMENT_INTAKE_REFUSE.notPublic };
  let answer: StreamedAnswer;
  try {
    answer = await fetcher(url, "application/pdf");
  } catch {
    return { error: DOCUMENT_INTAKE_REFUSE.notPublic };
  }
  const timer = setTimeout(() => answer.close(), deadlineMs);
  try {
    if (answer.status >= 300 && answer.status < 400) return { error: DOCUMENT_INTAKE_REFUSE.redirect };
    if (answer.status !== 200) return { error: DOCUMENT_INTAKE_REFUSE.status(answer.status) };
    const type = (answer.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (type !== "application/pdf") return { error: DOCUMENT_INTAKE_REFUSE.type(type) };
    const length = Number(answer.headers["content-length"]);
    if (!Number.isInteger(length) || length <= 0) return { error: DOCUMENT_INTAKE_REFUSE.length };
    if (length > DOCUMENT_MAX_BYTES) return { error: DOCUMENT_REFUSE.size };
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for await (const chunk of answer.body) {
        total += chunk.length;
        if (total > length) return { error: DOCUMENT_INTAKE_REFUSE.short };
        chunks.push(chunk);
      }
    } catch {
      return { error: DOCUMENT_INTAKE_REFUSE.short };
    }
    if (total !== length) return { error: DOCUMENT_INTAKE_REFUSE.short };
    const last = url.pathname.split("/").pop() ?? "";
    return keepDocument(db, by, { name: input.name?.trim() || last, bytes: Buffer.concat(chunks) });
  } finally {
    clearTimeout(timer);
    answer.close();
  }
}
