import { env, type Env } from "@/lib/config/env";
import type { CorsacDocument } from "./client";

/**
 * The practice Corsac (`CORSAC_FAKE_DIR`, the preview and the demo): Corsac's `/api/v1` answered inside Growth's own
 * process from a folder, with no key and no network. It keeps the rules Growth leans on: an `Idempotency-Key` replays
 * the first answer, only a draft is sent or deleted, only a draft or a pending document is voided. Its documents are
 * never in test mode, so a signed release agrees its testimonial. A box with a real link refuses the switch
 * (`lib/config/env.ts`).
 */

const fs = () => process.getBuiltinModule("node:fs");
const join = (...parts: string[]) => process.getBuiltinModule("node:path").join(...parts);

export const PRACTICE_CORSAC_ORIGIN = "https://practice-corsac.invalid";
export const practiceCorsacDir = (e: Pick<Env, "CORSAC_FAKE_DIR"> = env()): string | null => e.CORSAC_FAKE_DIR ?? null;
export const isPracticeCorsacId = (id: string | null | undefined): boolean => Boolean(id && /^(tpl|doc)_practice_/.test(id));

export type PracticeSigner = "sign" | "decline" | "wait";

interface Book {
  documents: Record<string, CorsacDocument & { templateId: string }>;
  idempotency: Record<string, { body: string; answer: unknown }>;
}

const read = <T>(dir: string, name: string, empty: T): T => {
  const file = join(dir, name);
  return fs().existsSync(file) ? { ...empty, ...(JSON.parse(fs().readFileSync(file, "utf8")) as T) } : empty;
};
function write(dir: string, name: string, value: unknown): void {
  fs().mkdirSync(dir, { recursive: true });
  const part = join(dir, `${name}.${process.pid}.part`);
  fs().writeFileSync(part, JSON.stringify(value));
  fs().renameSync(part, join(dir, name));
}

export function writePracticeCorsacTemplates(dir: string, templates: CorsacDocument[]): void {
  if (templates.some((t) => !isPracticeCorsacId(t.id))) throw new Error("A practice Corsac template's id starts tpl_practice_.");
  write(dir, "templates.json", { templates });
}
export function writePracticeCorsacSigners(dir: string, signers: Record<string, PracticeSigner>): void {
  write(dir, "signers.json", { signers });
}
export const readPracticeCorsacBook = (dir: string): Book => read<Book>(dir, "book.json", { documents: {}, idempotency: {} });
const templatesOf = (dir: string) => read<{ templates: CorsacDocument[] }>(dir, "templates.json", { templates: [] }).templates;
const signersOf = (dir: string) => read<{ signers: Record<string, PracticeSigner> }>(dir, "signers.json", { signers: {} }).signers;

const problem = (status: number, title: string, detail: string) => ({ status, body: { title, detail } });
const publicDoc = ({ templateId: _t, ...doc }: CorsacDocument & { templateId: string }): CorsacDocument => doc;

export function practiceCorsacAnswer(dir: string, req: { method: string; path: string; body: unknown; idempotencyKey: string | null }, now: Date = new Date()): { status: number; body: unknown } {
  const m = /^\/api\/v1\/(templates|documents)(?:\/([^/]+))?(?:\/(documents|send|void))?$/.exec(req.path);
  if (!m) return problem(404, "Not found", "No such path.");
  const [, kind, id, action] = m as unknown as [string, string, string | undefined, string | undefined];
  const book = readPracticeCorsacBook(dir);
  const at = now.toISOString();
  if (kind === "templates") {
    if (req.method === "GET" && !id) return { status: 200, body: { data: templatesOf(dir), nextCursor: null } };
    const t = templatesOf(dir).find((x) => x.id === id);
    if (!t) return problem(404, "Not found", "No such template.");
    if (req.method === "GET" && !action) return { status: 200, body: t };
    if (req.method !== "POST" || action !== "documents") return problem(404, "Not found", "No such path.");
    const raw = JSON.stringify(req.body);
    if (req.idempotencyKey && book.idempotency[req.idempotencyKey]) {
      const seen = book.idempotency[req.idempotencyKey]!;
      return seen.body === raw ? { status: 201, body: seen.answer } : problem(422, "Idempotency key reused", "Another body was sent with this key.");
    }
    const body = req.body as { title?: string; bindings: Array<{ roleName: string; name: string; email: string }>; prefill?: Record<string, { value: string; readOnly?: boolean }> };
    const roles = t.recipients ?? [];
    if (roles.length !== body.bindings.length || roles.some((r) => !body.bindings.some((b) => b.roleName === r.roleName))) return problem(422, "Unprocessable", "Every role is bound exactly once.");
    const n = Object.keys(book.documents).length + 1;
    const docId = `doc_practice_${String(n).padStart(4, "0")}`;
    const recipients = roles.map((r, i) => {
      const b = body.bindings.find((x) => x.roleName === r.roleName)!;
      return { ...r, id: `${docId}_r${i + 1}`, name: b.name, email: b.email.toLowerCase(), completedAt: null, declinedAt: null };
    });
    const fields = (t.fields ?? []).map((f, i) => {
      const fill = body.prefill?.[f.id];
      if (fill && f.type !== "text") return null;
      const who = recipients[roles.findIndex((r) => r.id === f.recipientId)]!;
      return { ...f, id: `${docId}_f${i + 1}`, recipientId: who.id, value: fill?.value ?? null, readOnly: fill?.readOnly ?? f.readOnly };
    });
    if (fields.includes(null)) return problem(422, "Unprocessable", "Only a text box is prefilled.");
    const doc = { id: docId, templateId: t.id, kind: "document" as const, title: body.title ?? t.title, status: "draft" as const, testMode: false, createdAt: at, sentAt: null, completedAt: null, voidedAt: null, declinedAt: null, recipients, fields: fields as NonNullable<CorsacDocument["fields"]> };
    book.documents[docId] = doc;
    if (req.idempotencyKey) book.idempotency[req.idempotencyKey] = { body: raw, answer: publicDoc(doc) };
    write(dir, "book.json", book);
    return { status: 201, body: publicDoc(doc) };
  }
  const doc = id ? book.documents[id] : undefined;
  if (!doc) return problem(404, "Not found", "No such document.");
  if (req.method === "GET" && !action) {
    if (doc.status === "pending") {
      const who = doc.recipients?.[0];
      const plan = who ? signersOf(dir)[who.email] : undefined;
      if (plan === "sign") Object.assign(doc, { status: "completed", completedAt: at, recipients: doc.recipients!.map((r) => ({ ...r, completedAt: at })) });
      if (plan === "decline") Object.assign(doc, { status: "declined", declinedAt: at, recipients: doc.recipients!.map((r) => ({ ...r, declinedAt: at })) });
      if (plan === "sign" || plan === "decline") write(dir, "book.json", book);
    }
    return { status: 200, body: publicDoc(doc) };
  }
  if (req.method === "POST" && action === "send") {
    if (doc.status === "pending" && req.idempotencyKey && book.idempotency[req.idempotencyKey]) return { status: 200, body: book.idempotency[req.idempotencyKey]!.answer };
    if (doc.status !== "draft") return problem(409, "Conflict", "Only a draft is sent.");
    Object.assign(doc, { status: "pending", sentAt: at });
    if (req.idempotencyKey) book.idempotency[req.idempotencyKey] = { body: JSON.stringify(req.body), answer: publicDoc(doc) };
    write(dir, "book.json", book);
    return { status: 200, body: publicDoc(doc) };
  }
  if (req.method === "POST" && action === "void") {
    if (doc.status !== "draft" && doc.status !== "pending") return problem(409, "Conflict", "Only a draft or a document out for signature is voided.");
    Object.assign(doc, { status: "voided", voidedAt: at });
    write(dir, "book.json", book);
    return { status: 200, body: publicDoc(doc) };
  }
  if (req.method === "DELETE" && !action) {
    if (doc.status !== "draft") return problem(409, "Conflict", "Only a draft is deleted.");
    delete book.documents[doc.id];
    write(dir, "book.json", book);
    return { status: 204, body: null };
  }
  return problem(404, "Not found", "No such path.");
}

export function practiceCorsacFetch(dir: string): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== PRACTICE_CORSAC_ORIGIN) throw new Error("The practice Corsac answers only its own address.");
    const headers = new Headers(init?.headers);
    let body: unknown = null;
    try {
      body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    } catch {
      return Response.json({ title: "Bad request", detail: "The body is not JSON." }, { status: 400 });
    }
    const answer = practiceCorsacAnswer(dir, { method: init?.method ?? "GET", path: url.pathname, body, idempotencyKey: headers.get("idempotency-key") });
    return answer.status === 204 ? new Response(null, { status: 204 }) : Response.json(answer.body, { status: answer.status });
  }) as typeof fetch;
}

const T = "tpl_practice_quote";
const R = `${T}_r1`;
const box = (id: string, label: string, type = "text") => ({ id: `${T}_${id}`, recipientId: R, type, page: 1, label, readOnly: false, value: null });
export const practiceReleaseTemplate = {
  document: {
    id: T,
    kind: "template",
    title: "Permission to quote",
    status: "draft",
    testMode: false,
    createdAt: "2026-11-02T09:00:00.000Z",
    sentAt: null,
    completedAt: null,
    voidedAt: null,
    declinedAt: null,
    recipients: [{ id: R, name: "", email: "", role: "signer", roleName: "Customer", completedAt: null, declinedAt: null }],
    fields: [box("words", "Their words"), box("name", "Their name"), box("withdraw", "How to withdraw"), box("sign", "Signature", "signature")],
  } satisfies CorsacDocument,
  settings: { templateId: T, role: "Customer", wordsField: `${T}_words`, nameField: `${T}_name`, withdrawField: `${T}_withdraw` },
};

export const PRACTICE_CORSAC_WORDS = {
  linked: "Linked to the practice Corsac of this demo, kept inside this app: its release template and documents are made up, its customers sign or decline as the demo planned, and nothing is sent to any other server.",
  crossTitle: "Not asked of this Corsac",
  crossOff: "This release's document is in the practice Corsac of a demo, which is not on here: nothing about it is asked of this Corsac.",
  crossOn: "This release's document is in a real Corsac: the practice Corsac of this demo is not asked about it.",
};
