/**
 * A fake Corsac for Library's tests (lib/integrations/corsac/*.int.test.ts and the screenshots), generated from Corsac's committed OpenAPI document (products/corsac/lib/api/openapi.json,
 * held to Corsac's routes by its own openapi.test.ts):
 *
 * - **Only what the spec has.** A path or method the document does not list is answered 404 and recorded
 *   as a violation, and so is a request body its schema refuses (422) and a response this fake would give
 *   that the spec's own schema does not describe. A test ends by expecting `violations` to be empty.
 * - **Corsac's rules where Library leans on them**: a key reaches only shared templates and its own
 *   documents (404 otherwise), instantiation binds every role exactly once and prefills only text fields,
 *   Idempotency-Key replays the first answer and refuses another body (422), a signing link exists only
 *   while the document is pending (409), and only a draft or pending document is voided.
 * - **Levers a real Corsac's people would pull**: a signer completing it, a void (also of a completed
 *   document, which Corsac's API refuses, to prove a closing fact on a document a gate opened), a deletion,
 *   and the endpoint going down or hanging. `event()` signs a webhook body as Corsac does.
 *
 * Never a real Corsac: it listens on 127.0.0.1 only.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { signBody } from "@codefox/shared/contracts/hmac.ts";
import { makePdf } from "./pdf";

/** Corsac's committed document, read from the repository (tests run from products/library). */
export const SPEC_FILE = path.resolve(process.cwd(), "../corsac/lib/api/openapi.json");

type Schema = Record<string, unknown>;
interface Spec {
  paths: Record<string, Record<string, { requestBody?: { content?: Record<string, { schema: Schema }> }; responses: Record<string, { content?: Record<string, { schema: Schema }> }> }>>;
  components: { schemas: Record<string, Schema> };
}

export const loadSpec = (): Spec => JSON.parse(readFileSync(SPEC_FILE, "utf8")) as Spec;

/** The JSON Schema the spec writes (zod-to-openapi's 3.1 subset), checked: answers what does not hold. */
export function check(spec: Spec, schema: Schema, value: unknown, at = "$"): string[] {
  if (typeof schema.$ref === "string") return check(spec, spec.components.schemas[schema.$ref.split("/").pop()!]!, value, at);
  const out: string[] = [];
  const types = schema.type === undefined ? null : ([] as string[]).concat(schema.type as string | string[]);
  const kind = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
  if (types && !types.some((t) => t === kind || (t === "number" && kind === "integer"))) return [`${at}: ${kind}, not ${types.join("|")}`];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) out.push(`${at}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) out.push(`${at}: shorter than ${schema.minLength}`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) out.push(`${at}: longer than ${schema.maxLength}`);
    if (schema.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) out.push(`${at}: not an email`);
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) out.push(`${at}: below ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) out.push(`${at}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) out.push(`${at}: fewer than ${schema.minItems}`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) out.push(`${at}: more than ${schema.maxItems}`);
    if (schema.items) value.forEach((v, i) => out.push(...check(spec, schema.items as Schema, v, `${at}[${i}]`)));
  }
  if (kind === "object") {
    const obj = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    for (const r of (schema.required ?? []) as string[]) if (!(r in obj)) out.push(`${at}.${r}: missing`);
    for (const [k, v] of Object.entries(obj)) {
      if (props[k]) out.push(...check(spec, props[k]!, v, `${at}.${k}`));
      else if (schema.additionalProperties === false) out.push(`${at}.${k}: not allowed`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object") out.push(...check(spec, schema.additionalProperties as Schema, v, `${at}.${k}`));
    }
  }
  return out;
}

/** The spec's path template that matches a path under /api/v1, and its id. */
export function route(spec: Spec, method: string, pathname: string): { template: string; id: string | null } | null {
  for (const template of Object.keys(spec.paths)) {
    const re = new RegExp(`^${template.replace(/\{[^}]+\}/g, "([^/]+)")}$`);
    const m = re.exec(pathname);
    if (m && spec.paths[template]![method.toLowerCase()]) return { template, id: m[1] ? decodeURIComponent(m[1]) : null };
  }
  return null;
}

type Status = "draft" | "pending" | "completed" | "declined" | "voided" | "expired";
interface Recipient {
  id: string;
  name: string;
  email: string;
  role: "signer" | "approver" | "viewer" | "cc";
  roleName: string | null;
  completedAt: string | null;
}
interface Field {
  id: string;
  recipientId: string;
  type: "signature" | "text" | "date" | "checkbox";
  page: number;
  label: string | null;
  value: string | null;
  readOnly: boolean;
}
interface Doc {
  id: string;
  kind: "document" | "template";
  title: string;
  status: Status;
  testMode: boolean;
  signersMayDelegate: boolean;
  createdAt: string;
  sentAt: string | null;
  completedAt: string | null;
  voidedAt: string | null;
  declinedAt: string | null;
  recipients: Recipient[];
  fields: Field[];
  /** A template the organisation shares (the agent's key sees it). */
  shared: boolean;
  /** The key's own (a document it made). */
  mine: boolean;
  deleted: boolean;
}

export interface FakeTemplate {
  title: string;
  roles: Array<{ roleName: string; role?: Recipient["role"] }>;
  /** Text fields, by label, for the role named. */
  fields?: Array<{ label: string; roleName: string }>;
  shared?: boolean;
  testMode?: boolean;
}

const id = (prefix: string) => `${prefix}_${randomBytes(8).toString("hex")}`;
const iso = (d = new Date()) => d.toISOString();

export interface FakeCorsac {
  origin: string;
  apiKey: string;
  webhookSecret: string;
  identity: { id: string; name: string; email: string; kind: "person" | "agent"; role: string };
  /** `ok`, `down` (every call 503), or `hang` (no answer until the caller gives up). */
  mode: "ok" | "down" | "hang";
  calls: Array<{ method: string; path: string; body: unknown }>;
  violations: string[];
  docs: Map<string, Doc>;
  template(t: FakeTemplate): string;
  /** The documents the key made, newest last. */
  made(): Doc[];
  /** Every signer signs: the document completes. */
  complete(docId: string, at?: Date): void;
  /** Voided, whatever its status (a lever: Corsac's API voids only a draft or pending document). */
  voidNow(docId: string, at?: Date): void;
  decline(docId: string, at?: Date): void;
  /** Deleted in Corsac (or handed to someone else): the key's reads answer 404. */
  remove(docId: string): void;
  /** A webhook delivery as Corsac signs it: the body, and its `X-Corsac-Signature`. */
  event(event: string, docId: string, at?: Date): { body: string; signature: string };
  /** Empty again, answering: no templates, documents, calls or violations (one server serves a whole test file). */
  reset(): void;
  close(): Promise<void>;
}

export async function fakeCorsac(opts: { port?: number; apiKey?: string; webhookSecret?: string } = {}): Promise<FakeCorsac> {
  const spec = loadSpec();
  const docs = new Map<string, Doc>();
  const idem = new Map<string, { hash: string; status: number; body: unknown }>();
  const fake = {
    origin: "",
    apiKey: opts.apiKey ?? `csk_fake_${randomBytes(12).toString("hex")}`,
    webhookSecret: opts.webhookSecret ?? `whsec_${randomBytes(24).toString("hex")}`,
    identity: { id: id("usr"), name: "Organisation service identity", email: "service@agents.example.test", kind: "agent" as "person" | "agent", role: "member" },
    mode: "ok" as FakeCorsac["mode"],
    calls: [] as FakeCorsac["calls"],
    violations: [] as string[],
    docs,
  };

  const recipientOut = (r: Recipient, d: Doc) => ({
    id: r.id,
    name: r.name,
    email: r.email,
    role: r.role,
    orderIndex: null,
    authMethod: "email_link" as const,
    roleName: r.roleName,
    sentAt: d.sentAt,
    openedAt: null,
    viewedAt: null,
    completedAt: r.completedAt,
    declinedAt: d.declinedAt,
    declineReason: null,
    reminderCount: 0,
  });
  const fieldOut = (f: Field) => ({ id: f.id, recipientId: f.recipientId, type: f.type, page: f.page, x: 0.1, y: 0.1, w: 0.3, h: 0.05, required: true, readOnly: f.readOnly, label: f.label, value: f.value, options: null, insertedAt: null });
  const docOut = (d: Doc, detail: boolean) => ({
    id: d.id,
    kind: d.kind,
    title: d.title,
    status: d.status,
    ordering: "parallel" as const,
    testMode: d.testMode,
    distribution: "email" as const,
    emailSubject: null,
    emailMessage: null,
    otpRequired: false,
    signersMayDelegate: d.signersMayDelegate,
    reminderCadenceDays: null,
    reminderCap: null,
    expiresAt: null,
    createdAt: d.createdAt,
    sentAt: d.sentAt,
    completedAt: d.completedAt,
    declinedAt: d.declinedAt,
    voidedAt: d.voidedAt,
    recipients: d.recipients.map((r) => recipientOut(r, d)),
    ...(detail ? { fields: d.fields.map(fieldOut) } : {}),
  });
  const problem = (status: number, title: string, detail?: string) => ({ status, body: { type: "about:blank", title, status, ...(detail ? { detail } : {}) } });

  function handle(method: string, template: string, docId: string | null, body: unknown, url: URL): { status: number; body: unknown; pdf?: Buffer } {
    const doc = docId ? docs.get(docId) : undefined;
    const ownDoc = doc && doc.kind === "document" && doc.mine && !doc.deleted ? doc : null;
    const usable = doc && doc.kind === "template" && (doc.shared || doc.mine) && !doc.deleted ? doc : null;
    switch (`${method} ${template}`) {
      case "GET /me":
        return { status: 200, body: fake.identity };
      case "GET /templates": {
        const all = [...docs.values()].filter((d) => d.kind === "template" && (d.shared || d.mine) && !d.deleted && (url.searchParams.get("include_test") === "true" || !d.testMode));
        return { status: 200, body: { data: all.reverse().map((d) => docOut(d, false)), nextCursor: null } };
      }
      case "GET /templates/{id}":
        return usable ? { status: 200, body: docOut(usable, true) } : problem(404, "Not found", `template not found: ${docId}`);
      case "POST /templates/{id}/documents": {
        if (!usable) return problem(404, "Not found", `template not found: ${docId}`);
        const b = body as { title?: string; bindings: Array<{ roleName: string; name: string; email: string }>; prefill?: Record<string, { value: string; readOnly?: boolean }> };
        const roles = usable.recipients.map((r) => r.roleName ?? "");
        const bound = b.bindings.map((x) => x.roleName);
        if (new Set(bound).size !== bound.length || roles.some((r) => !bound.includes(r)) || bound.some((r) => !roles.includes(r)))
          return problem(422, "Unprocessable", `every role is bound exactly once: ${roles.join(", ")}`);
        for (const [fieldId] of Object.entries(b.prefill ?? {})) {
          const f = usable.fields.find((x) => x.id === fieldId);
          if (!f) return problem(422, "Unprocessable", `prefill references unknown field: ${fieldId}`);
          if (f.type !== "text" && f.type !== "checkbox") return problem(422, "Unprocessable", `prefill is only allowed on text and checkbox fields (${fieldId} is ${f.type})`);
        }
        const recipientOf = new Map<string, string>();
        const made: Doc = {
          ...usable,
          id: id("doc"),
          kind: "document",
          title: b.title ?? usable.title,
          status: "draft",
          createdAt: iso(),
          sentAt: null,
          shared: false,
          mine: true,
          recipients: usable.recipients.map((p) => {
            const x = b.bindings.find((y) => y.roleName === p.roleName)!;
            // As Corsac answers: the made document's recipients lose the template's role name.
            const r = { ...p, id: id("rcp"), name: x.name, email: x.email.toLowerCase(), roleName: null };
            recipientOf.set(p.id, r.id);
            return r;
          }),
          fields: [],
        };
        made.fields = usable.fields.map((f) => ({ ...f, id: id("fld"), recipientId: recipientOf.get(f.recipientId)!, value: b.prefill?.[f.id]?.value ?? f.value, readOnly: b.prefill?.[f.id]?.readOnly ? true : f.readOnly }));
        docs.set(made.id, made);
        return { status: 201, body: docOut(made, true) };
      }
      case "POST /documents/{id}/send": {
        if (!ownDoc) return problem(404, "Not found", `document not found: ${docId}`);
        if (ownDoc.status !== "draft") return problem(409, "Conflict", `Document is ${ownDoc.status}`);
        ownDoc.status = "pending";
        ownDoc.sentAt = iso();
        ownDoc.signersMayDelegate = (body as { signersMayDelegate?: boolean } | null)?.signersMayDelegate ?? false;
        return { status: 202, body: docOut(ownDoc, true) };
      }
      case "GET /documents/{id}":
        return ownDoc ? { status: 200, body: docOut(ownDoc, true) } : problem(404, "Not found", `document not found: ${docId}`);
      case "GET /documents/{id}/download":
        // The sealed copy exists once every signer has signed (Corsac seals on completion).
        if (!ownDoc) return problem(404, "Not found", `document not found: ${docId}`);
        if (ownDoc.status !== "completed") return problem(409, "Conflict", "Document is not yet sealed");
        return { status: 200, body: null, pdf: makePdf([`${ownDoc.title}`, `Signed on ${ownDoc.completedAt}`]) };
      case "POST /documents/{id}/void": {
        if (!ownDoc) return problem(404, "Not found", `document not found: ${docId}`);
        if (ownDoc.status !== "draft" && ownDoc.status !== "pending") return problem(409, "Conflict", `Document is ${ownDoc.status}, it can no longer be voided`);
        ownDoc.status = "voided";
        ownDoc.voidedAt = iso();
        return { status: 202, body: docOut(ownDoc, true) };
      }
      case "GET /recipients/{id}/signing-url": {
        const d = [...docs.values()].find((x) => x.kind === "document" && x.mine && !x.deleted && x.recipients.some((r) => r.id === docId));
        if (!d) return problem(404, "Not found", `recipient not found: ${docId}`);
        if (d.status !== "pending") return problem(409, "Conflict", `Document is ${d.status}, signing links are live only while the document is pending`);
        return { status: 200, body: { url: `${fake.origin}/sign/sgn_${createHash("sha256").update(docId!).digest("hex").slice(0, 24)}` } };
      }
    }
    return problem(501, "Not in this fake", `${method} ${template}`);
  }

  async function serve(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://fake");
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: unknown = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw;
    }
    const method = req.method ?? "GET";
    const pathname = url.pathname.replace(/^\/api\/v1/, "");
    fake.calls.push({ method, path: pathname, body });
    const send = (status: number, out: unknown) => {
      res.writeHead(status, { "content-type": status >= 400 ? "application/problem+json" : "application/json" }).end(JSON.stringify(out));
    };
    if (fake.mode === "hang") return; // never answers: the caller's budget decides
    if (fake.mode === "down") return send(503, { type: "about:blank", title: "Service unavailable", status: 503 });
    // The page a signing link opens, so a browser sent there lands somewhere it can be seen.
    if (url.pathname.startsWith("/sign/")) return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end('<!doctype html><title>Corsac</title><h1>Corsac: sign the document</h1><p>A fake for Library\'s tests.</p>');
    if (!url.pathname.startsWith("/api/v1/")) return send(404, { type: "about:blank", title: "Not found", status: 404 });
    const found = route(spec, method, pathname);
    if (!found) {
      fake.violations.push(`${method} ${pathname} is not in Corsac's OpenAPI document`);
      return send(404, { type: "about:blank", title: "Not found", status: 404 });
    }
    if (req.headers.authorization !== `Bearer ${fake.apiKey}`) return send(401, { type: "about:blank", title: "Unauthorized", status: 401 });
    const op = spec.paths[found.template]![method.toLowerCase()]!;
    const reqSchema = op.requestBody?.content?.["application/json"]?.schema;
    if (reqSchema && body !== null) {
      const wrong = check(spec, reqSchema, body);
      if (wrong.length) {
        fake.violations.push(`${method} ${found.template} body: ${wrong.join("; ")}`);
        return send(422, { type: "about:blank", title: "Validation failed", status: 422, detail: wrong.join("; ") });
      }
    }
    const key = req.headers["idempotency-key"];
    const hash = createHash("sha256").update(`${method}\n${pathname}\n${raw}`).digest("hex");
    if (typeof key === "string") {
      const seen = idem.get(key);
      if (seen && seen.hash !== hash) return send(422, { type: "about:blank", title: "Idempotency-Key reused with a different request", status: 422 });
      if (seen) return send(seen.status, seen.body);
    }
    const out = handle(method, found.template, found.id, body, url);
    const declared = op.responses[String(out.status)];
    if (!declared) fake.violations.push(`${method} ${found.template} answered ${out.status}, which the spec does not list`);
    const resSchema = declared?.content?.[out.status >= 400 ? "application/problem+json" : "application/json"]?.schema;
    if (resSchema) {
      const wrong = check(spec, resSchema, out.body);
      if (wrong.length) fake.violations.push(`${method} ${found.template} ${out.status} answer: ${wrong.join("; ")}`);
    }
    if (typeof key === "string" && out.status >= 200 && out.status < 300) idem.set(key, { hash, status: out.status, body: out.body });
    if (out.pdf) return void res.writeHead(out.status, { "content-type": "application/pdf", "content-length": String(out.pdf.length) }).end(out.pdf);
    send(out.status, out.body);
  }

  const server: Server = createServer((req, res) => {
    serve(req, res).catch((err) => {
      fake.violations.push(`the fake threw: ${String(err)}`);
      res.writeHead(500).end();
    });
  });
  await new Promise<void>((r) => server.listen(opts.port ?? 0, "127.0.0.1", r));
  fake.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const must = (docId: string) => {
    const d = docs.get(docId);
    if (!d) throw new Error(`the fake has no document ${docId}`);
    return d;
  };
  return Object.assign(fake, {
    template(t: FakeTemplate) {
      const tid = id("doc");
      const recipients: Recipient[] = t.roles.map((r) => ({ id: id("rcp"), name: r.roleName, email: "", role: r.role ?? "signer", roleName: r.roleName, completedAt: null }));
      const fields: Field[] = (t.fields ?? []).map((f, i) => ({ id: id("fld"), recipientId: recipients.find((r) => r.roleName === f.roleName)!.id, type: "text" as const, page: 1 + (i % 2), label: f.label, value: null, readOnly: false }));
      for (const r of recipients) fields.push({ id: id("fld"), recipientId: r.id, type: "signature", page: 2, label: null, value: null, readOnly: false });
      docs.set(tid, { id: tid, kind: "template", title: t.title, status: "draft", testMode: !!t.testMode, signersMayDelegate: false, createdAt: iso(), sentAt: null, completedAt: null, voidedAt: null, declinedAt: null, recipients, fields, shared: t.shared ?? true, mine: false, deleted: false });
      return tid;
    },
    made: () => [...docs.values()].filter((d) => d.kind === "document"),
    complete(docId: string, at = new Date()) {
      const d = must(docId);
      d.status = "completed";
      d.completedAt = iso(at);
      for (const r of d.recipients) r.completedAt = iso(at);
    },
    voidNow(docId: string, at = new Date()) {
      const d = must(docId);
      d.status = "voided";
      d.voidedAt = iso(at);
    },
    decline(docId: string, at = new Date()) {
      const d = must(docId);
      d.status = "declined";
      d.declinedAt = iso(at);
    },
    remove(docId: string) {
      must(docId).deleted = true;
    },
    event(event: string, docId: string, at = new Date()) {
      const d = must(docId);
      const body = JSON.stringify({ event, timestamp: iso(at), documentId: d.id, title: d.title, ...(d.testMode ? { test_mode: true } : {}) });
      return { body, signature: signBody(body, fake.webhookSecret) };
    },
    reset() {
      docs.clear();
      idem.clear();
      fake.calls.length = 0;
      fake.violations.length = 0;
      fake.mode = "ok";
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  }) as FakeCorsac;
}
