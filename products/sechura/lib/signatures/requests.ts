import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { CORSAC_ID_SHAPE, CorsacError, type CorsacConnection, type CorsacDocument } from "@codefox/shared/contracts/corsac-api.ts";
import type { Actor } from "@/lib/access/actor";
import { assertCanWrite, recordAccessView } from "@/lib/access/decision";
import { maskComputed } from "@/lib/core/computed/sources";
import { currencyDigits } from "@/components/fields/format";
import { notifiable, readableCard, type ReadableCard } from "@/lib/core/card/access";
import { DomainError, notFound } from "@/lib/core/errors";
import { wantsNotice } from "@/lib/core/preferences/keys";
import { notificationPrefsOf } from "@/lib/core/preferences/store";
import type { FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import { loadRecords } from "@/lib/core/records/rows";
import { one, rows, toDate, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { queuePush } from "@/lib/push/queue";
import { cellText } from "@/lib/ui/clipboard";
import { fennecCompany } from "@/lib/fennec/peer";
import { corsac, corsacConnection, documentHref, saidNo, SIGNATURES } from "./corsac";

/**
 * Only a person sends, on the record's own card: there is no tool and no automation action for it, because it
 * emails people outside the company and cannot be called back. The row is written first, and the document's id
 * before it is sent, so nothing is out that no row knows of. When Corsac's answer was lost, the worker asks
 * what happened (`syncSignatures`) and never sends by itself: a document found unsent is deleted there.
 * Signers come from Fennec, read as the person sending and never kept here.
 */

export type SignatureStatus = "sending" | "sent" | "completed" | "declined" | "voided" | "expired";
export interface SignaturePerson { name: string; email: string; role: string; completedAt: string | null; declinedAt: string | null }
export interface SignatureView {
  id: Id; title: string; status: SignatureStatus; people: Array<{ name: string; signed: boolean; declined: boolean; signs: boolean }>;
  sentByName: string; createdAt: string; endedAt: string | null; href: string | null;
  /** The signed PDF opens from here for this reader. */
  copy: boolean;
}

/** How often the worker asks Corsac about what is out. */
export const SIGNATURE_SYNC_MS = 5 * 60_000;
/** A row still `sending` after this was left by a request that ended early: its own calls take less. */
const SENDING_MS = 2 * 60_000;
const SYNC_BATCH = 50;
/** One person's sends in an hour: each emails somebody outside. */
const MAX_AN_HOUR = 30;

const invalid = (message: string, field?: string) => new DomainError("validation", message, field ? { field } : undefined);
const NO_ANSWER = `${SIGNATURES} did not answer. Nothing was sent. Try again in a moment.`;

const whyNot = (e: CorsacError): string => (e.status === 401 || e.status === 403
  ? `${SIGNATURES} refused this app's key. Ask whoever looks after the server to connect the products again.`
  : `${SIGNATURES} could not send it: ${(e.detail ?? e.title).replace(/\.$/, "")}. Nothing was sent.`);

function connection(): CorsacConnection {
  const conn = corsacConnection();
  if (!conn) throw notFound();
  return conn;
}

const UNDER_WAY = { status: "sending", emailed: null } as const;

/** The people of the company; a guest or a client has no part in what the company sends. */
const isMember = (actor: Actor) => actor.principal.kind === "member" && actor.channel === "ui";

/** Cancelling needs what sending does, but for an archived record: what is out from it can still be taken back. */
function assertMayCancel(actor: Actor, { scope, defs, rec }: ReadableCard): void {
  if (!isMember(actor)) throw new DomainError("forbidden", "A person sends a document for signature from the record's own page.");
  const view = recordAccessView(defs, rec.row);
  assertCanWrite(scope, "link", view, view);
}

function assertMaySend(actor: Actor, card: ReadableCard): void {
  assertMayCancel(actor, card);
  if (card.rec.row.archivedAt) throw invalid("This record is archived. Restore it first.");
}

function may(check: typeof assertMaySend, actor: Actor, card: ReadableCard): boolean {
  try { check(actor, card); return true; } catch { return false; }
}

type Row = { id: Id; workspace_id: Id; record_id: Id; title: string; people: SignaturePerson[]; document_id: string | null; status: SignatureStatus; sent_by: Id; sent_by_name: string; created_at: unknown; ended_at: unknown };
const SELECT = sql`SELECT s.*, p.name AS sent_by_name FROM record_signature s JOIN principal p ON p.id = s.sent_by`;

const viewOf = (r: Row, copy: boolean): SignatureView => ({
  copy,
  id: r.id, title: r.title, status: r.status, sentByName: r.sent_by_name, createdAt: toDate(r.created_at)!.toISOString(), endedAt: toDate(r.ended_at)?.toISOString() ?? null,
  people: r.people.map((p) => ({ name: p.name, signed: !!p.completedAt, declined: !!p.declinedAt, signs: p.role !== "cc" && p.role !== "viewer" })),
  href: r.status === "sending" ? null : documentHref(r.document_id),
});

/**
 * Who may read a signed document here: whoever sent it, and anybody who could send one and sees every value of the
 * record, since its boxes were filled from them. `maskComputed` takes out what this reader may not see.
 */
async function readsAll(tx: Tx, actor: Actor, card: ReadableCard): Promise<boolean> {
  if (!may(assertMayCancel, actor, card)) return false;
  const whole = JSON.stringify(card.rec.row.values);
  await maskComputed(tx, card.scope, card.defs, [card.rec]);
  return JSON.stringify(card.rec.row.values) === whole;
}
const copyFor = (actor: Actor, r: Row, all: boolean) => r.status === "completed" && !!r.document_id && (all || r.sent_by === actor.principal.id);

/** For the company's people who can read the record; null for anybody else, and where Corsac is not linked. */
export async function listSignatures(tx: Tx, actor: Actor, recordId: Id): Promise<{ canSend: boolean; canCancel: boolean; requests: SignatureView[] } | null> {
  const card = await readableCard(tx, actor, recordId);
  if (!isMember(actor) || !corsacConnection()) return null;
  const found = await rows<Row>(tx, sql`${SELECT} WHERE s.record_id = ${card.rec.row.id} ORDER BY s.created_at DESC, s.id DESC`);
  const [canSend, canCancel] = [may(assertMaySend, actor, card), may(assertMayCancel, actor, card)];
  const all = await readsAll(tx, actor, card);
  return { canSend, canCancel, requests: found.map((r) => viewOf(r, copyFor(actor, r, all))) };
}

const COPY_BYTES = 50 * 1024 * 1024;
/** Nothing of the signed PDF is kept here. */
export async function signedCopy(actor: Actor, recordId: Id, id: unknown): Promise<{ title: string; bytes: Uint8Array }> {
  const conn = connection();
  const row = await withReadSnapshot(async (tx) => {
    const card = await readableCard(tx, actor, recordId);
    if (!isMember(actor) || !isUuid(id)) return null;
    const r = await one<Row>(tx, sql`${SELECT} WHERE s.id = ${id} AND s.record_id = ${card.rec.row.id}`);
    return r && copyFor(actor, r, await readsAll(tx, actor, card)) ? r : null;
  });
  if (!row) throw notFound();
  const bytes = await corsac.downloadSigned(conn, row.document_id!, { maxBytes: COPY_BYTES }).catch((e: unknown) => {
    if (e instanceof CorsacError && e.status === 409) throw invalid(`${SIGNATURES} is still sealing it. Try again in a minute.`);
    throw invalid(saidNo(e) ? `${SIGNATURES} could not give the signed copy: ${(e.detail ?? e.title).replace(/\.$/, "")}.` : `${SIGNATURES} did not answer. Try again in a moment.`);
  });
  return { title: row.title, bytes };
}

export interface Signers { client: string; people: Array<{ name: string; email: string }> }
/**
 * Read as the person sending, so somebody with no place in Fennec is offered nobody. Null where there is no
 * client, no link, or no answer: the names are typed.
 */
export async function signersOf(actor: Actor, recordId: Id): Promise<Signers | null> {
  connection();
  const companyId = await withReadSnapshot(async (tx) => {
    const card = await readableCard(tx, actor, recordId);
    assertMaySend(actor, card);
    const { clientAccountId, boardId } = card.rec.row;
    return (await one<{ id: string | null }>(tx, sql`
      SELECT fennec_company_id AS id FROM client_account
      WHERE id = coalesce(${clientAccountId}::uuid, (SELECT client_account_id FROM board WHERE id = ${boardId})) AND archived_at IS NULL`))?.id;
  });
  const found = companyId ? await fennecCompany(actor, companyId, true) : null;
  if (found?.state !== "found" || !found.people.length) return null;
  return { client: found.company.name, people: found.people.map(({ name, email }) => ({ name, email })) };
}

/** The templates a document can be made from: the ones the company shares in Corsac, without its practice ones. */
export async function signatureTemplates(actor: Actor, recordId: Id): Promise<Array<{ id: string; title: string }>> {
  const conn = connection();
  await withReadSnapshot(async (tx) => assertMaySend(actor, await readableCard(tx, actor, recordId)));
  const out: Array<{ id: string; title: string }> = [];
  let cursor: string | null = null;
  do {
    const page: { data: CorsacDocument[]; nextCursor: string | null } = await corsac.templatePage(conn, cursor).catch(unanswered);
    out.push(...page.data.filter((t) => !t.testMode).map(({ id, title }) => ({ id, title })));
    cursor = page.nextCursor;
  } while (cursor && out.length < 500);
  return out;
}

function unanswered(e: unknown): never {
  throw invalid(saidNo(e) ? whyNot(e) : NO_ANSWER);
}

async function templateOf(conn: CorsacConnection, id: string): Promise<CorsacDocument> {
  if (!CORSAC_ID_SHAPE.test(id)) throw invalid("Choose a template.", "template");
  const t = await corsac.getTemplate(conn, id).catch((e: unknown) => {
    if (e instanceof CorsacError && e.status === 404) throw invalid(`${SIGNATURES} no longer shares that template. Choose another.`, "template");
    return unanswered(e);
  });
  if (t.testMode) throw invalid("That is a practice template. Choose one that is not.", "template");
  return t;
}

const textBoxes = (t: CorsacDocument) => (t.fields ?? []).filter((f) => f.type === "text");
const nameOf = (words: string) => words.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A field that names people or other records says nothing. */
function boxText(defs: ObjectTypeDef, f: FieldDef, row: RecordRow): string {
  const v = row.values[f.key];
  if (v === null || v === undefined || ["person", "people", "team", "checkbox", "link", "dependency", "file", "signature", "button", "time_tracking"].includes(f.type)) return "";
  if (f.type === "currency" || f.options.resultType === "currency") {
    const currency = f.options.currency ?? "GBP";
    return typeof v === "number" ? new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(v / 10 ** currencyDigits(currency)) : "";
  }
  if (f.type === "date" && typeof v === "string") return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${v}T00:00:00Z`));
  return cellText(defs, f.key, f, row, [], []).slice(0, 2000);
}

export interface TemplateForm {
  title: string;
  roles: Array<{ name: string; signs: boolean; email: string }>;
  /** `locked`: whoever signs cannot change it (Corsac leaves a box its template requires open to them). */
  boxes: Array<{ id: string; label: string; value: string; locked: boolean }>;
}

/** Only the record's fields this reader can see fill the boxes. */
export async function signatureForm(actor: Actor, recordId: Id, templateId: string): Promise<TemplateForm> {
  const conn = connection();
  const { scope, defs, rec } = await withReadSnapshot(async (tx) => {
    const card = await readableCard(tx, actor, recordId);
    assertMaySend(actor, card);
    // A calculated value that draws on something this reader cannot see is empty here, as on the card.
    await maskComputed(tx, card.scope, card.defs, [card.rec]);
    return card;
  });
  const t = await templateOf(conn, templateId);
  const fields = defs.fields.filter((f) => !f.archivedAt && !scope.rules.hidden.has(f.id));
  const said = new Map(fields.map((f) => [nameOf(f.name), boxText(defs, f, rec.row)]));
  const email = fields.filter((f) => f.type === "email").map((f) => rec.row.values[f.key]).find((v): v is string => typeof v === "string" && !!v) ?? "";
  return {
    title: `${t.title}: ${rec.row.title}`.slice(0, 200),
    roles: (t.recipients ?? []).map((r, i) => ({ name: r.roleName ?? r.name, signs: r.role !== "cc" && r.role !== "viewer", email: i === 0 ? email : "" })),
    boxes: textBoxes(t).filter((f) => f.label && !f.readOnly).map((f) => ({ id: f.id, label: f.label!, value: said.get(nameOf(f.label!)) ?? "", locked: !f.required })),
  };
}

const line = (max: number, what: string) => z.string().transform((s) => s.trim()).pipe(z.string().min(1, `Give ${what}.`).max(max, `Shorten ${what}.`));
const SendInput = z.object({
  id: z.string().refine(isUuid, "Try again."),
  template: z.string(),
  title: line(200, "the document's name"),
  people: z.array(z.object({ role: z.string().min(1), name: line(200, "each person's name"), email: z.string().transform((s) => s.trim().toLowerCase()).pipe(z.string().email("Give each person's email address.").max(254)) }).strict()).min(1).max(20),
  boxes: z.record(z.string(), z.string().max(2000, "Shorten what a box says.")).default({}),
}).strict();

/**
 * The same press twice answers the first one's state. `sending` is no failure and no success: Corsac did not
 * say whether it went, and the worker finds out. `emailed`: null when this press is not the one that knows.
 */
export async function sendForSignature(actor: Actor, recordId: Id, raw: unknown): Promise<{ status: SignatureStatus; emailed: boolean | null }> {
  const conn = connection();
  const read = SendInput.safeParse(raw);
  if (!read.success) throw invalid(read.error.issues[0]!.message, String(read.error.issues[0]!.path[0] ?? ""));
  const input = read.data;
  await withReadSnapshot(async (tx) => assertMaySend(actor, await readableCard(tx, actor, recordId)));

  const t = await templateOf(conn, input.template);
  const roles = (t.recipients ?? []).map((r) => r.roleName ?? r.name);
  if (roles.length !== input.people.length || new Set(input.people.map((p) => p.role)).size !== roles.length || input.people.some((p) => !roles.includes(p.role)))
    throw invalid("The template changed. Choose it again.", "template");
  const boxes = new Map(textBoxes(t).map((f) => [f.id, f]));
  const filled = Object.entries(input.boxes).map(([id, value]) => [id, value.trim()] as const).filter(([, value]) => value);
  if (filled.some(([id]) => !boxes.has(id))) throw invalid("The template changed. Choose it again.", "template");

  const roleOf = new Map((t.recipients ?? []).map((r) => [r.roleName ?? r.name, r.role]));
  const people: SignaturePerson[] = input.people.map((p) => ({ name: p.name, email: p.email, role: roleOf.get(p.role)!, completedAt: null, declinedAt: null }));
  const made = await withCommandTx(async (tx) => {
    const card = await readableCard(tx, actor, recordId);
    assertMaySend(actor, card);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`record_signature:${actor.principal.id}`}, 0))`);
    const before = await one<{ status: SignatureStatus; mine: boolean }>(tx, sql`
      SELECT status, sent_by = ${actor.principal.id} AND record_id = ${card.rec.row.id} AS mine FROM record_signature WHERE id = ${input.id}`);
    if (before && !before.mine) throw notFound();
    if (before) return before.status;
    const { n } = (await one<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM record_signature WHERE sent_by = ${actor.principal.id} AND created_at > now() - interval '1 hour'`))!;
    if (n >= MAX_AN_HOUR) throw new DomainError("rate_limited", `You sent ${MAX_AN_HOUR} documents in the last hour. Try again later.`);
    await tx.execute(sql`
      INSERT INTO record_signature (id, workspace_id, record_id, title, people, sent_by)
      VALUES (${input.id}, ${actor.principal.workspaceId}, ${card.rec.row.id}, ${input.title}, ${JSON.stringify(people)}::jsonb, ${actor.principal.id})`);
    return null;
  });
  if (made) return { status: made, emailed: null };

  let doc: CorsacDocument;
  try {
    doc = await corsac.instantiate(conn, t.id, {
      title: input.title,
      bindings: input.people.map((p) => ({ roleName: p.role, name: p.name, email: p.email })),
      prefill: Object.fromEntries(filled.map(([id, value]) => [id, { value, readOnly: !boxes.get(id)!.required }])),
      source: { app: "sechura", kind: "record", id: recordId },
    }, { idempotencyKey: `sechura-sign-${input.id}` });
  } catch (e) {
    // Not sent, whatever happened: a draft Corsac may have made is never sent by itself.
    await forget(input.id);
    return unanswered(e);
  }
  const kept = await withCommandTx((tx) => one(tx, sql`UPDATE record_signature SET document_id = ${doc.id} WHERE id = ${input.id} AND status = 'sending' RETURNING id`));
  if (!kept) {
    // The row went while Corsac was making it (the worker gave it up): nothing goes out without one.
    await corsac.deleteDraft(conn, doc.id).catch(() => undefined);
    throw invalid(NO_ANSWER);
  }

  try {
    doc = await corsac.send(conn, doc.id, { signersMayDelegate: false }, { idempotencyKey: `sechura-send-${input.id}` });
  } catch (e) {
    if (!saidNo(e)) return UNDER_WAY;
    await corsac.deleteDraft(conn, doc.id).catch(() => undefined);
    await forget(input.id);
    throw invalid(whyNot(e));
  }
  const status = await withCommandTx((tx) => record(tx, input.id, doc, null));
  return { status: status ?? "sent", emailed: doc.emailed !== false };
}

const forget = (id: Id) => withCommandTx((tx) => tx.execute(sql`DELETE FROM record_signature WHERE id = ${id} AND status = 'sending'`));

export async function cancelSignature(actor: Actor, recordId: Id, id: unknown): Promise<SignatureStatus> {
  const conn = connection();
  const row = await withReadSnapshot(async (tx) => {
    const card = await readableCard(tx, actor, recordId);
    assertMayCancel(actor, card);
    return isUuid(id) ? one<Row>(tx, sql`${SELECT} WHERE s.id = ${id} AND s.record_id = ${card.rec.row.id}`) : null;
  });
  if (!row) throw notFound();
  if (row.status !== "sent" || !row.document_id) return row.status;
  let voided = true;
  try {
    await corsac.voidDocument(conn, row.document_id, "The sender cancelled this request.");
  } catch (e) {
    voided = false;
    // It ended there first: say how. Anything else is a refusal or no answer.
    if (!(e instanceof CorsacError && e.status === 409)) throw invalid(saidNo(e) ? whyNot(e).replace("send it", "cancel it").replace(" Nothing was sent.", "") : `${SIGNATURES} did not answer. Try again in a moment.`);
  }
  const doc = await corsac.getDocument(conn, row.document_id).catch(() => null);
  if (!doc && !voided) return row.status;
  return withCommandTx(async (tx) => {
    // Whoever cancelled knows; whoever sent it, when that is somebody else, is told.
    const now = await record(tx, row.id, doc ?? { status: "voided" }, actor.principal.id);
    // The worker may have read it first: where it stands is then on the row.
    return now ?? (await one<{ status: SignatureStatus }>(tx, sql`SELECT status FROM record_signature WHERE id = ${row.id}`))?.status ?? row.status;
  });
}

const STANDS: Record<CorsacDocument["status"], SignatureStatus | null> = { draft: null, pending: "sent", completed: "completed", declined: "declined", voided: "voided", expired: "expired" };
const ENDED: Partial<Record<SignatureStatus, string>> = { completed: "was signed by everyone", declined: "was declined", voided: "was cancelled", expired: "ran out before it was signed" };

/** Once per document; the person who sent it is told how it ended, unless they did it. */
async function record(tx: Tx, id: Id, doc: Pick<CorsacDocument, "status"> & Partial<CorsacDocument>, by: Id | null): Promise<SignatureStatus | null> {
  const status = STANDS[doc.status];
  if (!status) return null;
  const people: SignaturePerson[] = (doc.recipients ?? []).map((r) => ({ name: r.name, email: r.email, role: r.role, completedAt: r.completedAt, declinedAt: r.declinedAt }));
  const ended = doc.completedAt ?? doc.declinedAt ?? doc.voidedAt ?? new Date().toISOString();
  const moved = await one<{ record_id: Id; title: string; sent_by: Id; was: SignatureStatus }>(tx, sql`
    WITH was AS (SELECT id, status FROM record_signature WHERE id = ${id} AND status IN ('sending', 'sent') FOR UPDATE)
    UPDATE record_signature s SET status = ${status}, checked_at = now(), ended_at = ${status === "sent" ? null : ended}::timestamptz,
      people = CASE WHEN ${people.length} > 0 THEN ${JSON.stringify(people)}::jsonb ELSE s.people END
    FROM was WHERE s.id = was.id RETURNING s.record_id, s.title, s.sent_by, was.status AS was`);
  if (moved && ENDED[status] && moved.sent_by !== by) await tell(tx, moved.record_id, moved.sent_by, `“${moved.title}” ${ENDED[status]}.`, `signature:${id}:${status}`);
  return moved ? status : null;
}

/** Only while they can still read the record; anchored on its latest event, as an automation's is. */
async function tell(tx: Tx, recordId: Id, to: Id, message: string, ref: string): Promise<void> {
  const ws = (await one<{ workspace_id: Id }>(tx, sql`SELECT workspace_id FROM record_index WHERE id = ${recordId}`))?.workspace_id;
  const typeId = ws && (await typeOfRecord(tx, ws, recordId));
  if (!typeId) return;
  const defs = await loadTypeDefs(tx, typeId);
  const [rec] = await loadRecords(tx, defs, [recordId]);
  if (!rec || !(await notifiable(tx, defs, rec.row, to)) || !wantsNotice(await notificationPrefsOf(tx, to), "automation", "inbox")) return;
  const added = await one(tx, sql`
    INSERT INTO notification (id, workspace_id, recipient_id, record_id, event_id, kind, message, actor_id, effect_id)
    SELECT ${newId()}, ${ws}, ${to}, ${recordId}, max(id), 'automation', ${message}, ${to}, ${ref}
    FROM record_event WHERE record_id = ${recordId} HAVING max(id) IS NOT NULL
    ON CONFLICT (recipient_id, effect_id) WHERE effect_id IS NOT NULL DO NOTHING RETURNING id`);
  if (added) await queuePush(tx, to, recordId);
}

/** The longest unread first. Answers how many moved. */
export async function syncSignatures(): Promise<number> {
  const conn = corsacConnection();
  if (!conn) return 0;
  const open = await withReadSnapshot((tx) => rows<Row>(tx, sql`${SELECT}
    WHERE s.status = 'sent' OR (s.status = 'sending' AND s.created_at < now() - ${`${SENDING_MS} milliseconds`}::interval)
    ORDER BY s.checked_at NULLS FIRST, s.id LIMIT ${SYNC_BATCH}`));
  let moved = 0;
  for (const row of open) {
    let doc: CorsacDocument | null = null;
    if (row.document_id) {
      try {
        doc = await corsac.getDocument(conn, row.document_id);
      } catch (e) {
        // Not found is also what Corsac says of every document to a key that was changed: left as it is, and asked again.
        await withCommandTx((tx) => tx.execute(sql`UPDATE record_signature SET checked_at = now() WHERE id = ${row.id}`));
        if (!saidNo(e)) return moved;
        continue;
      }
    }
    if (doc && doc.status !== "draft") {
      const status = await withCommandTx((tx) => record(tx, row.id, doc!, null));
      if (status && status !== row.status) moved++;
      continue;
    }
    // Never sent. It is not sent now: a person presses Send.
    if (doc) {
      // A draft Corsac would not delete may have gone out this moment: the row stays, and is asked about again.
      const deleted = await corsac.deleteDraft(conn, doc.id).then(() => true, (e: unknown) => e instanceof CorsacError && e.status === 404);
      if (!deleted) continue;
    }
    await withCommandTx(async (tx) => {
      const gone = await one(tx, sql`DELETE FROM record_signature WHERE id = ${row.id} AND status = 'sending' RETURNING id`);
      if (gone) await tell(tx, row.record_id, row.sent_by, `“${row.title}” was not sent for signature. Send it again.`, `signature:${row.id}:unsent`);
    });
    moved++;
  }
  return moved;
}
