// Demo only. Mounted into the Corsac image as scripts/demo-seed.ts and run with `npx tsx`.
// Creates the demo admin, the REST key Fennec's paper integration uses, Larkmoor's NDA template,
// and the paper that continues the Fennec story, all shared with members (Settings, Sharing: the
// default a company sets so its people, and its agent, read its paper), each in a real state reached
// through Corsac's own services: NDAs sent, opened and waiting (Velmora, Harnwick), NDAs signed and sealed (Tessaly, Quillbrook,
// Orrinfield), Brennow's signed annual supply agreement, and Orrinfield's supply agreement still in draft.
// demo/seed/fennec-demo.ts then records each one on its Fennec deal. Idempotent: the key is upserted, and the
// documents are made only while the instance holds none. Nothing is emailed (EMAIL_BACKEND=none) and nothing is
// timestamped (TSA_ENABLED=false).
//
// Each document is then moved back to when it happened (`retime`), on the clock every demo seed shares: an NDA is
// sent before the call that mentions it (demo/seed/cape-demo.ts, arctic-demo.mjs) and after the enquiry that
// started the deal (pampas-demo.ts). The services stamp the present, and the audit trail hashes its own times, so
// the trail is re-chained exactly as appendEvent writes it (`canonicalEventBytes`, `hashEvent`) before the document
// is sealed; the seal itself, a system step, keeps the time it ran. `seedMore` then adds the rest of the desk (about
// forty documents in every state across Tamsin, Ruth and Jonah, templates, a bulk send), topped up by title.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, StandardFonts, rgb } from "@cantoo/pdf-lib";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { and, asc, eq, gte, isNotNull, isNull, lt, sql as dsql } from "drizzle-orm";
import { canonicalEventBytes, genesisHash, hashEvent } from "@/lib/audit/log";
import { bootstrapAdmin, needsSetup } from "@/lib/auth/bootstrap";
import { acceptConsent, acknowledgeCeremony, adoptSignature, approveCeremony, completeCeremony, declineCeremony, insertField, recordViewed } from "@/lib/ceremony/actions";
import { db, sql } from "@/lib/db/client";
import { apiKeys, auditEvents, bulkBatches, documents, fields, recipients, suiteEventOutbox, users, webhookDeliveries, webhooks } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { archiveDocument, createDocument, resendInvite, sendDocument, voidDocument } from "@/lib/documents/service";
import { instantiate } from "@/lib/documents/templates";
import { setDocumentVisibility } from "@/lib/documents/visibility";
import { getInstanceSettings, updateInstanceSettings } from "@/lib/settings";
import { newId } from "@/lib/ids";
import { runTerminalSeal } from "@/lib/seal/pipeline";
import { expireDueDocuments } from "@/lib/sweeps/expiry";

/** The template's one role, which Fennec's paper_fields maps to the counterparty. */
const SIGNER_ROLE = "Client signer";
/**
 * Each counterparty's own hand: the seed signs as they would, through the signing ceremony, with a drawn
 * signature stored as Corsac stores one (a transparent PNG of ink). The images sit beside this seed
 * (demo/seed/signatures, mounted at scripts/demo-signatures), drawn in Corsac's own Great Vibes face (OFL).
 */
const signatureOf = (name: string): Buffer => {
  const file = (who: string) => join(process.cwd(), "scripts", "demo-signatures", `${who.toLowerCase().replace(/[^a-z]+/g, "-")}.png`);
  // The demo person's hand is Tamsin Reed's whatever DEMO_NAME says; anyone else without an image signs in that hand too.
  return existsSync(file(name)) ? readFileSync(file(name)) : readFileSync(file("Tamsin Reed"));
};
const META = { ip: "203.0.113.10", userAgent: "foxden demo seed" };

async function pdf(title: string, clauses: string[], labels: Array<[string, number, number]>): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.04, 0.035, 0.03);
  const page = doc.addPage([612, 792]);
  page.drawText(title, { x: 61, y: 730, size: 22, font: bold, color: ink });
  page.drawText("Fictional demonstration document. Not a contract.", { x: 61, y: 706, size: 10, font, color: ink });
  clauses.forEach((line, i) => page.drawText(line, { x: 61, y: 660 - i * 22, size: 11, font, color: ink }));
  for (const [label, x, y] of labels) page.drawText(label, { x, y, size: 11, font: bold, color: ink });
  return Buffer.from(await doc.save());
}

/** The demo person's name, the same in every app's seed (DEMO_NAME when the compose sets one). */
const VISITOR = process.env.DEMO_NAME?.trim() || "Tamsin Reed";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const now = Date.now();
const midnight = now - (now % DAY);
const hoursAgo = (hours: number) => new Date(now - hours * HOUR);
/** `day` days ago (0 today) at `hour` UTC, the clock demo/seed/cape-demo.ts times its calls by. */
const at = (day: number, hour: number) => new Date(Math.min(midnight - day * DAY + hour * HOUR, now - 10 * MINUTE));
const dateOf = (d: Date) => d.toISOString().slice(0, 10);

/** When each piece of paper happened. `viewed` without `signed` is opened and waiting. */
interface Moments {
  created?: Date;
  sent?: Date;
  viewed?: Date;
  signed?: Date;
}

/**
 * Which of the four moments an event belongs to: everything before the send is the drafting, and so on. A field
 * filled before the send is the sender's prefill (a template NDA's Counterparty and Effective date), part of the
 * drafting: only after the send does a filled field belong to the signing.
 */
const PHASE_OF: Record<string, number> = { sent: 1, link_opened: 2, viewed: 2, consent_accepted: 3, signature_adopted: 3, field_completed: 3, recipient_completed: 3, completed: 3 };

/**
 * Moves a document the seed has just made back to its moments: its rows, and its audit trail, re-chained as
 * appendEvent chains it so verifyChain still holds. Run before the seal, which then certifies the moved trail.
 */
// The bell's notices about a document (the suite inbox stores the document as the notice's href) take its story date.
async function dateNotices(documentId: string, at: Date): Promise<void> {
  await db.execute(dsql`update inbox_notices set created_at = ${at.toISOString()}::timestamptz where href = ${`/documents/${documentId}`}`);
}

async function retime(documentId: string, m: Moments): Promise<void> {
  const sent = m.sent ?? null;
  const signed = m.signed ?? null;
  const viewed = m.viewed ?? (signed ? new Date(signed.getTime() - 10 * MINUTE) : null);
  const created = m.created ?? (sent ? new Date(sent.getTime() - 20 * MINUTE) : new Date(now));
  const anchors = [created, sent ?? created, viewed ?? sent ?? created, signed ?? viewed ?? sent ?? created];
  const events = await db.select().from(auditEvents).where(eq(auditEvents.documentId, documentId)).orderBy(asc(auditEvents.seq));
  let phase = 0;
  let wentOut = false;
  const steps = [0, 0, 0, 0];
  let prev = genesisHash(documentId);
  for (const e of events) {
    if (e.type === "sent") wentOut = true;
    if (wentOut) phase = Math.max(phase, PHASE_OF[e.type] ?? 0);
    const ts = new Date(anchors[phase]!.getTime() + steps[phase]! * 15_000);
    steps[phase] = steps[phase]! + 1;
    const record = JSON.parse(e.canonicalBytes.toString("utf8")) as Parameters<typeof canonicalEventBytes>[0];
    const canonicalBytes = canonicalEventBytes({ ...record, ts: ts.toISOString() });
    const eventHash = hashEvent(prev, canonicalBytes);
    await db.update(auditEvents).set({ canonicalBytes, prevHash: prev, eventHash, createdAt: ts }).where(eq(auditEvents.id, e.id));
    prev = eventHash;
  }
  // When the services sent it, before it moves: a field filled before then is the sender's prefill.
  const [before] = await db.select({ sentAt: documents.sentAt }).from(documents).where(eq(documents.id, documentId)).limit(1);
  const sentByService = before?.sentAt ?? null;
  // A signing deadline stays where the send put it: later than the story needs, never already passed.
  await db
    .update(documents)
    .set({ createdAt: created, ...(sent ? { sentAt: sent } : {}), ...(signed ? { completedAt: signed } : {}) })
    .where(eq(documents.id, documentId));
  for (const r of await db.select().from(recipients).where(eq(recipients.documentId, documentId))) {
    await db
      .update(recipients)
      .set({
        sentAt: r.sentAt && sent ? sent : r.sentAt,
        openedAt: r.openedAt && viewed ? new Date(viewed.getTime() - 3_000) : r.openedAt,
        viewedAt: r.viewedAt && viewed ? viewed : r.viewedAt,
        completedAt: r.completedAt && signed ? signed : r.completedAt,
      })
      .where(eq(recipients.id, r.id));
  }
  const filled = and(eq(fields.documentId, documentId), isNotNull(fields.insertedAt));
  if (sentByService) {
    await db.update(fields).set({ insertedAt: created }).where(and(filled, lt(fields.insertedAt, sentByService)));
    if (signed) await db.update(fields).set({ insertedAt: signed }).where(and(filled, gte(fields.insertedAt, sentByService)));
  } else if (signed) {
    await db.update(fields).set({ insertedAt: signed }).where(filled);
  }
  const told = signed ?? viewed ?? sent;
  if (told) await dateNotices(documentId, told);
  // What Corsac told the suite (Admin's Activity and its week), at the moment it happened: the worker that posts the
  // outbox starts after this seed, so the event leaves with its story date.
  if (signed) {
    const queued = await db.select().from(suiteEventOutbox).where(dsql`${suiteEventOutbox.event}->'subject'->>'documentId' = ${documentId}`);
    for (const row of queued) {
      if (row.event.type !== "corsac.document.completed") continue;
      await db.update(suiteEventOutbox).set({ event: { ...row.event, occurredAt: signed.toISOString() } }).where(eq(suiteEventOutbox.id, row.id));
    }
  }
}

/** The address book is derived from what was sent: each person first and last used when their paper went out. */
async function dateContacts(ownerId: string): Promise<void> {
  await db.execute(dsql`
    update contacts c set created_at = s.first, last_used_at = s.last
    from (
      select lower(r.email) as email, min(r.sent_at) as first, max(r.sent_at) as last
      from recipients r join documents d on d.id = r.document_id
      where r.sent_at is not null and d.owner_id = ${ownerId}
      group by 1
    ) s
    where c.owner_id = ${ownerId} and lower(c.email) = s.email`);
}

/** The NDA template: the counterparty's name and the effective date are boxes Fennec (or an agent) prefills. */
async function ndaTemplate(ownerId: string): Promise<{ id: string; counterparty: string; effective: string }> {
  const bytes = await pdf(
    "Mutual Non-Disclosure Agreement",
    [
      "Larkmoor Supply Co. and the counterparty named below each agree to keep the other's",
      "confidential information private, to use it only to evaluate and carry out a supply",
      "or fit-out project between them, and to return or destroy it when asked.",
      "This agreement lasts two years from the effective date.",
    ],
    [
      ["Counterparty:", 61, 540],
      ["Effective date:", 61, 505],
      ["Signed for the counterparty:", 61, 300],
      ["Date:", 355, 300],
    ],
  );
  const { id } = await createDocument(db, { ownerId, title: "Mutual NDA", kind: "template", pdf: { bytes, filename: "larkmoor-mutual-nda.pdf" } });
  const signer = await addRecipient(db, id, { name: SIGNER_ROLE, roleName: SIGNER_ROLE, email: "client-signer@example.com", role: "signer", orderIndex: 1 });
  const counterparty = await addField(db, id, { recipientId: signer.id, type: "text", label: "Counterparty", page: 1, x: 0.3, y: 0.305, w: 0.55, h: 0.035 });
  const effective = await addField(db, id, { recipientId: signer.id, type: "text", label: "Effective date", page: 1, x: 0.3, y: 0.35, w: 0.3, h: 0.035 });
  await addField(db, id, { recipientId: signer.id, type: "signature", page: 1, x: 0.1, y: 0.635, w: 0.32, h: 0.06, required: true });
  await addField(db, id, { recipientId: signer.id, type: "date", page: 1, x: 0.62, y: 0.64, w: 0.18, h: 0.04, required: true });
  return { id, counterparty: counterparty.id, effective: effective.id };
}

/** Sign every field the document's one signer owns, as they would in the ceremony, then seal it. */
async function signAsCounterparty(documentId: string, name: string, signedOn: string): Promise<void> {
  const [signer] = await db.select().from(recipients).where(eq(recipients.documentId, documentId)).limit(1);
  const token = signer.signingToken!;
  await recordViewed(db, token, META);
  await acceptConsent(db, token, META);
  await adoptSignature(db, token, { mode: "draw", png: signatureOf(name) }, META);
  for (const field of await db.select().from(fields).where(eq(fields.recipientId, signer.id))) {
    if (field.type === "signature") await insertField(db, token, { fieldId: field.id }, META);
    else if (field.type === "date") await insertField(db, token, { fieldId: field.id, value: signedOn }, META);
  }
  await completeCeremony(db, token, META);
}

/** Corsac's worker starts after this seed (demo/compose.yml), so the seal the completion enqueued is run here, once the trail is moved. */
async function seal(documentId: string): Promise<void> {
  await runTerminalSeal(db, documentId).catch((err) => console.warn(`  (seal of ${documentId} skipped: ${err instanceof Error ? err.message : err})`));
}

/**
 * The counterparty has the NDA open and has not signed it: Velmora's legal team holds theirs (the Arctic call says so).
 * The demo mails nobody, so without the view an agent reading Corsac took "not emailed" to mean it never arrived.
 */
async function openAsCounterparty(documentId: string): Promise<void> {
  const [signer] = await db.select().from(recipients).where(eq(recipients.documentId, documentId)).limit(1);
  await recordViewed(db, signer.signingToken!, META);
}

// ---------------------------------------------------------------------------------------------------------------
// The rest of Larkmoor's paper. The story above is what Fennec's deals refer to; this is the desk around it, so a
// visitor entering as any of the three people finds every list, filter and report populated: documents owned by
// Tamsin, Ruth and Jonah in every state (draft, out, opened and waiting, signed, declined, expired, voided,
// archived), multi-signer and sequential papers, an approver, a viewer and a copied colleague, an access code,
// reminders, templates, one bulk send, a webhook and a read-only key. Each is made through the same services (the
// ceremony included) and then moved back to when it happened by `retimeDoc`. Every document, template and row is
// topped up by its own title, so a run that stopped halfway is finished by the next, and a run that finds it all
// changes nothing.
// ---------------------------------------------------------------------------------------------------------------

type Person = { id: string; name: string; email: string };
type FieldKind = "signature" | "initials" | "date" | "name" | "email" | "text" | "checkbox" | "dropdown" | "radio";
/** An extra box on the paper beside the signature and date: what it asks, and what the signer answered. */
interface Extra {
  type: Exclude<FieldKind, "signature" | "initials" | "date">;
  label: string;
  options?: string[];
  answer?: string;
  required?: boolean;
}
type Did = "open" | "sign" | "approve" | "ack" | "decline";
interface Party {
  name: string;
  email: string;
  role?: "signer" | "approver" | "viewer" | "cc";
  /** The company the signature block is drawn for; omitted for Larkmoor's own people. */
  company?: string;
  extras?: Extra[];
  /** Templates: the role this person is bound to. */
  bind?: string;
  /** A code the sender shared with this signer (4 to 32 characters). */
  access?: string;
  did?: Did;
  /** When they opened it (default: a few hours after it reached them, or ten minutes before they acted). */
  viewed?: Date;
  /** When they signed, approved, acknowledged or declined. */
  at?: Date;
  reason?: string;
  reminders?: Date[];
  /** For a signer who answered a template's extra boxes: answers by label. */
  fill?: Record<string, string>;
}
interface Spec {
  owner: Person;
  title: string;
  filename: string;
  heading: string;
  clauses: string[];
  ordering?: "sequential";
  parties: Party[];
  sent?: Date;
  created?: Date;
  from?: Template;
  end?: { kind: "void"; at: Date; reason: string } | { kind: "expire"; at: Date };
  /** Days a still-open document has left to sign. */
  expiresIn?: number;
  archive?: boolean;
  bulk?: { id: string; row: number };
}
interface Template {
  id: string;
}

const lc = (s: string) => s.trim().toLowerCase();
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);
const sigY = (i: number) => 250 - i * 60;
const fy = (ptY: number) => (792 - ptY) / 792;

/** The paper a spec prints: its clauses, a labelled box for each extra, and a signature block for each signer. */
async function paperOf(s: { heading: string; clauses: string[]; parties: Party[] }): Promise<Buffer> {
  const labels: Array<[string, number, number]> = [];
  const signers = s.parties.filter((p) => (p.role ?? "signer") === "signer");
  signers.forEach((p, i) => {
    labels.push([`${p.company ? `Signed for ${p.company}` : "Countersigned for Larkmoor Supply Co."}:`, 61, sigY(i)]);
    labels.push(["Date:", 355, sigY(i)]);
    (p.extras ?? []).forEach((x, k) => labels.push([`${x.label}:`, 61, 440 - k * 40]));
  });
  return pdf(s.heading, s.clauses, labels);
}

/** Draws a signer's boxes on a draft: signature and date in their block, their extras in the column above. */
async function placeFields(documentId: string, recipientId: string, p: Party, index: number): Promise<void> {
  const y = sigY(index);
  await addField(db, documentId, { recipientId, type: "signature", page: 1, x: 0.1, y: fy(y) + 0.014, w: 0.32, h: 0.06, required: true });
  await addField(db, documentId, { recipientId, type: "date", page: 1, x: 0.62, y: fy(y) + 0.018, w: 0.18, h: 0.04, required: true });
  for (const [k, x] of (p.extras ?? []).entries()) {
    await addField(db, documentId, {
      recipientId,
      type: x.type,
      label: x.label,
      page: 1,
      x: 0.42,
      y: fy(440 - k * 40) - 0.012,
      w: x.type === "checkbox" ? 0.04 : 0.45,
      h: x.type === "checkbox" ? 0.04 : 0.032,
      required: x.required ?? x.type !== "checkbox",
      ...(x.options ? { options: x.options } : {}),
    });
  }
}

/** A person's own ceremony, through the same calls the signing page makes. */
async function act(documentId: string, p: Party, signedOn: string): Promise<void> {
  const [rcp] = await db.select().from(recipients).where(and(eq(recipients.documentId, documentId), dsql`lower(${recipients.email}) = ${lc(p.email)}`));
  const token = rcp!.signingToken!;
  await recordViewed(db, token, META);
  if (p.did === "open") return;
  await acceptConsent(db, token, META);
  if (p.did === "decline") {
    await declineCeremony(db, token, { reason: p.reason ?? "Not for us, thank you." }, META);
    return;
  }
  if (p.did === "approve") {
    await approveCeremony(db, token, META);
    return;
  }
  if (p.did === "ack") {
    await acknowledgeCeremony(db, token, META);
    return;
  }
  await adoptSignature(db, token, { mode: "draw", png: signatureOf(p.name) }, META);
  for (const f of await db.select().from(fields).where(eq(fields.recipientId, rcp!.id))) {
    if (f.readOnly || f.insertedAt) continue;
    if (f.type === "signature" || f.type === "initials") await insertField(db, token, { fieldId: f.id }, META);
    else if (f.type === "date") await insertField(db, token, { fieldId: f.id, value: signedOn }, META);
    else {
      const answer = p.fill?.[f.label ?? ""] ?? p.extras?.find((x) => x.label === f.label)?.answer;
      const value = answer ?? (f.type === "checkbox" ? "checked" : f.options?.[0] ?? (f.type === "email" ? p.email : f.type === "name" ? p.name : "Confirmed"));
      if (f.required || answer) await insertField(db, token, { fieldId: f.id, value }, META);
    }
  }
  await completeCeremony(db, token, META);
}

/** What a document's audit trail, rows and notices read as, once moved back to when each thing happened. */
interface Plan {
  created: Date;
  sent?: Date;
  who: Record<string, { sent?: Date; viewed?: Date; at?: Date; did?: Did; reminders?: Date[] }>;
  voided?: Date;
  expired?: Date;
}

/**
 * `retime` for more than one person: each event takes the moment of the person it is about (their send, their
 * opening, their signing or decline, their reminders), the trail is re-chained as appendEvent chains it, and the rows
 * and notices follow. A seal, run after this, keeps the time it ran.
 */
async function retimeDoc(documentId: string, plan: Plan): Promise<void> {
  const rcps = await db.select().from(recipients).where(eq(recipients.documentId, documentId));
  const byId = new Map(rcps.map((r) => [r.id, r]));
  const events = await db.select().from(auditEvents).where(eq(auditEvents.documentId, documentId)).orderBy(asc(auditEvents.seq));
  const completions = Object.values(plan.who).filter((w) => w.at && w.did !== "decline" && w.did !== "open").map((w) => w.at!.getTime());
  const completedAt = completions.length ? new Date(Math.max(...completions)) : undefined;
  const steps = new Map<string, number>();
  let wentOut = false;
  let prev = genesisHash(documentId);
  let prevTs = 0;
  let latest = plan.created;
  for (const e of events) {
    const record = JSON.parse(e.canonicalBytes.toString("utf8")) as Parameters<typeof canonicalEventBytes>[0];
    const rid = (record.payload as { recipientId?: string }).recipientId;
    const rcp = rid ? byId.get(rid) : undefined;
    const w = rcp ? plan.who[lc(rcp.email)] : undefined;
    const step = (key: string) => {
      const n = steps.get(key) ?? 0;
      steps.set(key, n + 1);
      return n * 10_000;
    };
    let base: Date | undefined;
    switch (e.type) {
      case "created":
        base = plan.created;
        break;
      case "sent":
        wentOut = true;
        base = w?.sent ?? plan.sent;
        break;
      case "link_opened":
        base = w?.viewed ? plus(w.viewed, -3_000) : undefined;
        break;
      case "viewed":
        base = w?.viewed;
        break;
      case "reminder_sent":
        base = w?.reminders?.[((record.payload as { reminderNumber?: number }).reminderNumber ?? 1) - 1];
        break;
      case "declined":
        base = w?.at;
        break;
      case "voided":
        base = plan.voided;
        break;
      case "expired":
        base = plan.expired;
        break;
      case "completed":
        base = completedAt;
        break;
      case "field_completed":
        base = !wentOut ? plan.created : w?.at ? plus(w.at, -120_000 + step(rid ?? "") ) : undefined;
        break;
      case "consent_accepted":
      case "signature_adopted":
      case "signature_reused":
        base = w?.at ? plus(w.at, -120_000 + step(rid ?? "")) : undefined;
        break;
      case "recipient_completed":
      case "recipient_approved":
      case "recipient_acknowledged":
        base = w?.at;
        break;
      default:
        base = undefined;
    }
    const ts = new Date(Math.max((base ?? new Date(prevTs)).getTime(), prevTs + 1_000));
    prevTs = ts.getTime();
    if (ts > latest) latest = ts;
    const canonicalBytes = canonicalEventBytes({ ...record, ts: ts.toISOString() });
    const eventHash = hashEvent(prev, canonicalBytes);
    await db.update(auditEvents).set({ canonicalBytes, prevHash: prev, eventHash, createdAt: ts }).where(eq(auditEvents.id, e.id));
    prev = eventHash;
  }
  const declined = Object.values(plan.who).find((w) => w.did === "decline");
  const [now0] = await db.select({ completedAt: documents.completedAt, declinedAt: documents.declinedAt }).from(documents).where(eq(documents.id, documentId));
  await db
    .update(documents)
    .set({
      createdAt: plan.created,
      ...(plan.sent ? { sentAt: plan.sent } : {}),
      ...(completedAt && now0?.completedAt ? { completedAt } : {}),
      ...(declined?.at && now0?.declinedAt ? { declinedAt: declined.at } : {}),
      ...(plan.voided ? { voidedAt: plan.voided } : {}),
      ...(plan.expired ? { expiresAt: plan.expired } : {}),
    })
    .where(eq(documents.id, documentId));
  for (const r of rcps) {
    const w = plan.who[lc(r.email)];
    const acted = w?.at && w.did !== "open";
    await db
      .update(recipients)
      .set({
        sentAt: r.sentAt ? (w?.sent ?? plan.sent ?? r.sentAt) : null,
        openedAt: r.openedAt && w?.viewed ? plus(w.viewed, -3_000) : r.openedAt,
        viewedAt: r.viewedAt && w?.viewed ? w.viewed : r.viewedAt,
        completedAt: r.completedAt && acted ? w!.at! : r.completedAt,
        declinedAt: r.declinedAt && acted ? w!.at! : r.declinedAt,
        lastRemindedAt: r.lastRemindedAt && w?.reminders?.length ? w.reminders[w.reminders.length - 1]! : r.lastRemindedAt,
      })
      .where(eq(recipients.id, r.id));
    // The sender's own prefills were stamped at the send; a signer's boxes carry the moment they signed.
    await db
      .update(fields)
      .set({ insertedAt: plan.created })
      .where(and(eq(fields.recipientId, r.id), isNotNull(fields.insertedAt), eq(fields.readOnly, true)));
    if (w?.at) await db.update(fields).set({ insertedAt: w.at }).where(and(eq(fields.recipientId, r.id), isNotNull(fields.insertedAt), eq(fields.readOnly, false)));
  }
  await dateNotices(documentId, latest);
  if (completedAt && now0?.completedAt) {
    for (const row of await db.select().from(suiteEventOutbox).where(dsql`${suiteEventOutbox.event}->'subject'->>'documentId' = ${documentId}`)) {
      if (row.event.type !== "corsac.document.completed") continue;
      await db.update(suiteEventOutbox).set({ event: { ...row.event, occurredAt: completedAt.toISOString() } }).where(eq(suiteEventOutbox.id, row.id));
    }
  }
}

/** Is there already a document or template of this name (the top-up's guard, one per spec)? */
async function exists(title: string, kind: "document" | "template" = "document"): Promise<string | null> {
  const [row] = await db.select({ id: documents.id }).from(documents).where(and(eq(documents.title, title), eq(documents.kind, kind))).limit(1);
  return row?.id ?? null;
}

/** One document, start to its present state. Returns its id, or null when it was already there. */
async function build(s: Spec): Promise<string | null> {
  if (await exists(s.title)) return null;
  const sequential = s.ordering === "sequential";
  let id: string;
  if (s.from) {
    ({ id } = await instantiate(db, s.from.id, {
      ownerId: s.owner.id,
      title: s.title,
      bindings: s.parties.map((p) => ({ roleName: p.bind!, name: p.name, email: p.email })),
    }));
  } else {
    ({ id } = await createDocument(db, {
      ownerId: s.owner.id,
      title: s.title,
      ...(sequential ? { ordering: "sequential" as const } : {}),
      pdf: { bytes: await paperOf(s), filename: s.filename },
    }));
    let block = 0;
    for (const [i, p] of s.parties.entries()) {
      const role = p.role ?? "signer";
      const rcp = await addRecipient(db, id, {
        name: p.name,
        email: p.email,
        role,
        ...(role === "cc" ? {} : { orderIndex: i + 1 }),
        ...(p.access ? { accessCode: p.access } : {}),
      });
      if (role === "signer") await placeFields(id, rcp.id, p, block++);
    }
  }
  const created = s.created ?? (s.sent ? plus(s.sent, -25 * MINUTE) : new Date(now - 2 * DAY));
  if (!s.sent) {
    await retimeDoc(id, { created, who: {} });
    console.log(`  + ${s.title} (draft)`);
    return id;
  }
  await sendDocument(db, id);
  const who: Plan["who"] = {};
  const rows = await db.select().from(recipients).where(eq(recipients.documentId, id));
  for (const [i, p] of s.parties.entries()) {
    const prior = s.parties[i - 1];
    const sent = !sequential || i === 0 ? s.sent : prior?.at && prior.did !== "open" && prior.did !== "decline" ? plus(prior.at, 2 * MINUTE) : undefined;
    const viewed = p.did ? (p.viewed ?? (p.at ? plus(p.at, -10 * MINUTE) : sent ? plus(sent, 3 * HOUR) : undefined)) : p.viewed;
    who[lc(p.email)] = { sent, viewed: viewed && sent && viewed < sent ? plus(sent, 20 * MINUTE) : viewed, at: p.at, did: p.did, reminders: p.reminders };
  }
  // What happened, in the order it happened: each reminder and each person's turn, by its moment, so the trail the
  // services write is in the order the story is told.
  const steps: Array<{ when: number; run: () => Promise<void> }> = [];
  for (const [i, p] of s.parties.entries()) {
    const rcp = rows.find((r) => lc(r.email) === lc(p.email))!;
    for (const r of p.reminders ?? []) steps.push({ when: r.getTime(), run: () => resendInvite(db, rcp.id) });
    if (p.did) steps.push({ when: (p.at ?? p.viewed ?? s.sent!).getTime() + i, run: () => act(id, p, dateOf(p.at ?? s.sent!)) });
  }
  steps.sort((a, b) => a.when - b.when);
  for (const step of steps) await step.run();
  const plan: Plan = { created, sent: s.sent, who };
  if (s.end?.kind === "void") {
    await voidDocument(db, id, { reason: s.end.reason });
    plan.voided = s.end.at;
  } else if (s.end?.kind === "expire") {
    await db.update(documents).set({ expiresAt: new Date(now - HOUR) }).where(eq(documents.id, id));
    await expireDueDocuments(db);
    plan.expired = s.end.at;
  } else if (s.expiresIn) {
    await db.update(documents).set({ expiresAt: new Date(now + s.expiresIn * DAY) }).where(eq(documents.id, id));
  }
  await retimeDoc(id, plan);
  const [row] = await db.select().from(documents).where(eq(documents.id, id));
  const done = Boolean(row!.completedAt || row!.declinedAt || row!.voidedAt || plan.expired);
  if (done) await seal(id);
  if (s.bulk) await db.update(documents).set({ bulkBatchId: s.bulk.id, bulkRow: s.bulk.row }).where(eq(documents.id, id));
  if (s.archive) await archiveDocument(db, id, s.owner.id);
  const state = row!.completedAt ? "signed" : row!.declinedAt ? "declined" : row!.voidedAt ? "voided" : plan.expired ? "expired" : "out for signature";
  console.log(`  + ${s.title} (${state})`);
  return id;
}

/** A template: one placeholder per role, each with a signature, a date and its own extra boxes. */
async function makeTemplate(owner: Person, title: string, filename: string, heading: string, clauses: string[], roles: Array<{ role: string; company?: string; extras?: Extra[] }>, created: Date): Promise<Template> {
  const found = await exists(title, "template");
  if (found) return { id: found };
  const parties: Party[] = roles.map((r) => ({ name: r.role, email: "role@example.com", company: r.company, extras: r.extras }));
  const { id } = await createDocument(db, {
    ownerId: owner.id,
    title,
    kind: "template",
    ...(roles.length > 1 ? { ordering: "sequential" as const } : {}),
    pdf: { bytes: await paperOf({ heading, clauses, parties }), filename },
  });
  let block = 0;
  for (const [i, p] of parties.entries()) {
    const rcp = await addRecipient(db, id, { name: p.name, roleName: p.name, email: `role-${i + 1}@example.com`, role: "signer", orderIndex: i + 1 });
    await placeFields(id, rcp.id, p, block++);
  }
  await retime(id, { created });
  console.log(`  + template ${title}`);
  return { id };
}

/** Ruth and Jonah sign in through Codefox Admin as members; their rows are made here so their paper has an owner. */
async function colleague(name: string, address: string): Promise<Person> {
  const [found] = await db.select().from(users).where(dsql`lower(${users.email}) = ${address}`).limit(1);
  if (found) return { id: found.id, name: found.name, email: found.email };
  const [made] = await db.insert(users).values({ id: newId("usr"), email: address, name, role: "member" }).returning();
  console.log(`  + member ${address}`);
  return { id: made!.id, name: made!.name, email: made!.email };
}

async function seedMore(tamsin: Person): Promise<void> {
  const ruth = await colleague("Ruth Calder", "ruth@example.com");
  const jonah = await colleague("Jonah Pell", "jonah@example.com");
  const me = (extra: Partial<Party> = {}): Party => ({ name: tamsin.name, email: tamsin.email, ...extra });
  const ru = (extra: Partial<Party> = {}): Party => ({ name: ruth.name, email: ruth.email, ...extra });
  const jo = (extra: Partial<Party> = {}): Party => ({ name: jonah.name, email: jonah.email, ...extra });
  const d = (day: number, hour: number) => at(day, hour);

  // Templates, one for each kind of paper a person here sends again and again.
  const acceptance = await makeTemplate(
    tamsin, "Quotation acceptance", "larkmoor-quotation-acceptance.pdf", "Quotation Acceptance",
    ["The client accepts Larkmoor Supply Co.'s quotation, including its scope, prices and delivery window.", "Prices hold for thirty days from the quotation date. Payment is 30% on order, 70% on completion.", "A purchase order number, where the client uses one, is quoted on every invoice."],
    [{ role: "Client signer", company: "the client", extras: [{ type: "text", label: "Purchase order number", required: false }] }], d(75, 10),
  );
  const survey = await makeTemplate(
    ruth, "Site survey consent", "larkmoor-site-survey-consent.pdf", "Site Survey Consent",
    ["Larkmoor Supply Co. will visit the site named below to measure, photograph and plan the work quoted.", "The visit takes about two hours and needs a named contact with access to every area to be surveyed.", "Photographs are used only to prepare the quotation and are deleted when it is won or lost."],
    [{ role: "Site contact", company: "the site", extras: [{ type: "checkbox", label: "I confirm access to every area", answer: "checked" }, { type: "text", label: "Site address", required: true }] }], d(70, 11),
  );
  const receipt = await makeTemplate(
    jonah, "Delivery receipt", "larkmoor-delivery-receipt.pdf", "Delivery Receipt",
    ["The receiver confirms the goods listed on the delivery note arrived at the address on the order.", "Anything damaged or missing is noted below at the time of delivery, with photographs where possible.", "Larkmoor Supply Co. replaces damaged or missing items at no charge when reported within two days."],
    [{ role: "Receiver", company: "the receiver", extras: [{ type: "dropdown", label: "Condition on arrival", options: ["Complete, no damage", "Damaged, see note", "Short, see note"] }, { type: "text", label: "Note", required: false }] }], d(68, 9),
  );
  const pricebook = await makeTemplate(
    tamsin, "Price book acknowledgement", "larkmoor-price-book-acknowledgement.pdf", "Price Book Acknowledgement",
    ["The client has received Larkmoor Supply Co.'s price book for the coming year and agrees that orders", "placed after its date are priced from it. Contract discounts agreed in writing continue to apply."],
    [{ role: "Client signer", company: "the client" }], d(66, 10),
  );
  await makeTemplate(
    tamsin, "Supply agreement (annual contract)", "larkmoor-supply-agreement.pdf", "Supply Agreement",
    ["Larkmoor Supply Co. supplies the client with shelving, racking, seating and handling gear for twelve months,", "at the price book less the annual supply contract discount. The client's own crew installs unless a fit-out is quoted.", "Invoices net 30, a purchase order number on each."],
    [{ role: "Client signer", company: "the client" }, { role: "Larkmoor countersigner" }], d(64, 10),
  );

  const ndaSpec = (company: string, p: Party, owner: Person, sent: Date, extra: Partial<Spec> = {}): Spec => ({
    owner,
    title: `Mutual NDA: ${company}`,
    filename: "larkmoor-mutual-nda.pdf",
    heading: "Mutual Non-Disclosure Agreement",
    clauses: ["Larkmoor Supply Co. and the counterparty named below each agree to keep the other's confidential information private,", `to use it only to evaluate and carry out a supply or fit-out project between them (here: ${company}),`, "and to return or destroy it when asked. This agreement lasts two years from the effective date."],
    parties: [{ ...p, company }],
    sent,
    ...extra,
  });

  // Tamsin's.
  await build({ owner: tamsin, title: "Quotation acceptance: Saltmere Foods", filename: "q-saltmere.pdf", heading: "", clauses: [], from: acceptance, sent: d(6, 10), parties: [{ name: "Sofia Lind", email: "sofia@saltmere-foods.example", bind: "Client signer", did: "sign", at: d(5, 14), fill: { "Purchase order number": "SF-7714" } }] });
  await build(ndaSpec("Saltmere Foods", { name: "Sofia Lind", email: "sofia@saltmere-foods.example", did: "sign", at: d(6, 16) }, tamsin, d(7, 11)));
  await build({
    ...ndaSpec("Dunbeck Realty", { name: "Owen Pryce", email: "owen@dunbeck-realty.example" }, tamsin, d(28, 9), { end: { kind: "expire", at: d(14, 9) } }),
  });
  await build(ndaSpec("Pennard Academy", { name: "Mateo Ruiz", email: "mateo@pennard-academy.example", did: "decline", at: d(4, 13), reason: "The school's governors require its own template. We will send ours." }, tamsin, d(5, 10)));
  await build({
    owner: tamsin, title: "Supply agreement: Quillbrook Foods (annual contract)", filename: "supply-agreement-quillbrook.pdf", heading: "Supply Agreement", ordering: "sequential",
    clauses: ["Larkmoor Supply Co. supplies Quillbrook Foods with cold-room shelving and handling gear for twelve months,", "at the price book less the annual supply contract discount. Quillbrook's crew installs at both sites.", "Invoices net 30, a purchase order number on each. Signed by Quillbrook's buyer and finance lead, then by Larkmoor."],
    sent: d(3, 10), expiresIn: 11,
    parties: [
      { name: "Priya Nand", email: "priya@quillbrook-foods.example", company: "Quillbrook Foods", did: "sign", viewed: d(3, 11), at: d(2, 15) },
      { name: "Ivo Marchetti", email: "ivo@quillbrook-foods.example", company: "Quillbrook Foods (finance)", did: "sign", viewed: d(2, 16), at: d(1, 9) },
      me({ extras: [{ type: "text", label: "Larkmoor order reference", answer: "LS-2056", required: false }] }),
    ],
  });
  await build({
    owner: tamsin, title: "Completion certificate: Brennow Textiles racking install", filename: "completion-brennow.pdf", heading: "Completion Certificate",
    clauses: ["The racking installed at Brennow Textiles' second warehouse has been inspected against the plan,", "load-tested bay by bay, and signed off by the people below. Twelve uprights were replaced before sign-off.", "Larkmoor Supply Co.'s warranty runs from the date of the last signature."],
    sent: d(31, 9),
    parties: [
      { name: "Hana Sato", email: "hana@brennow-textiles.example", company: "Brennow Textiles", did: "sign", at: d(30, 11) },
      { name: "Dev Ashworth", email: "dev@brennow-textiles.example", company: "Brennow Textiles (site lead)", did: "sign", at: d(30, 15) },
      jo({ did: "sign", at: d(31, 13) }),
      { name: "Facilities copy", email: "facilities@brennow-textiles.example", role: "cc" },
    ],
  });
  await build({
    owner: tamsin, title: "Supply agreement: Harnwick Events (first version)", filename: "supply-agreement-harnwick-v1.pdf", heading: "Supply Agreement",
    clauses: ["Stackable seating and storage cages for the new venue: 400 chairs, 12 cages, delivered in two drops.", "Payment 50% on order, 50% on delivery.", "Superseded: the quantities were wrong. A corrected version follows."],
    sent: d(5, 15), end: { kind: "void", at: d(4, 9), reason: "Chair quantity was 400, not 340. Reissuing." },
    parties: [{ name: "Lucas Brandt", email: "lucas@harnwick-events.example", company: "Harnwick Events", did: "open", viewed: d(5, 17) }],
  });
  await build({
    owner: tamsin, title: "Pricing schedule 2027: Orrinfield Motors", filename: "pricing-orrinfield.pdf", heading: "Pricing Schedule",
    clauses: ["Contract pricing for Orrinfield Motors for 2027: benches, racking, tool storage and installation.", "Protected by an access code, which Larkmoor has shared with Grace Oduya by phone.", "Prices exclude delivery and sales tax."],
    sent: d(1, 15), expiresIn: 13,
    parties: [{ name: "Grace Oduya", email: "grace@orrinfield-motors.example", company: "Orrinfield Motors", access: "LARK-2027" }],
  });
  await build({
    owner: tamsin, title: "Quotation acceptance: Tessaly Clinics (draft)", filename: "q-tessaly.pdf", heading: "Quotation Acceptance",
    clauses: ["Supply and installation for five waiting rooms: seating, side tables and display shelving.", "Draft: waiting on the final floor plans before the quotation is priced.", "Not yet sent."],
    created: d(2, 16), parties: [{ name: "Theo Marsh", email: "theo@tessaly-clinics.example", company: "Tessaly Clinics" }],
  });
  await build({
    owner: tamsin, title: "Vendor onboarding acknowledgement", filename: "vendor-onboarding.pdf", heading: "Vendor Onboarding Acknowledgement",
    clauses: ["Everyone who raises a purchase order for Larkmoor Supply Co. confirms they have read the supplier checklist,", "the approval limits, and the rule that no order goes out without a quotation on file.", "Reviewed every year; this is the 2027 round."],
    sent: d(2, 9), expiresIn: 12,
    parties: [me({ did: "sign", at: d(2, 9.5) }), jo({ reminders: [d(0, 7)] }), ru({ did: "open", viewed: d(1, 10) })],
  });

  // Ruth's.
  await build(ndaSpec("Ravelin Freight", { name: "Aisha Bello", email: "aisha@ravelin-freight.example", did: "open", viewed: d(3, 14), reminders: [d(1, 10)] }, ruth, d(4, 9)));
  await build(ndaSpec("Costalune Imports", { name: "Elena Voss", email: "elena@costalune-imports.example", did: "sign", at: d(5, 17) }, ruth, d(6, 9)));
  await build({ owner: ruth, title: "Site survey consent: Costalune Imports", filename: "s-costalune.pdf", heading: "", clauses: [], from: survey, sent: hoursAgo(30), parties: [{ name: "Elena Voss", email: "elena@costalune-imports.example", bind: "Site contact", did: "sign", at: hoursAgo(3), fill: { "Site address": "14 Quay Lane, first store", "I confirm access to every area": "checked" } }] });
  await build({ owner: ruth, title: "Site survey consent: Ravelin Freight", filename: "s-ravelin.pdf", heading: "", clauses: [], from: survey, sent: hoursAgo(20), expiresIn: 6, parties: [{ name: "Aisha Bello", email: "aisha@ravelin-freight.example", bind: "Site contact" }] });
  await build({ owner: ruth, title: "Quotation acceptance: Tessaly Clinics, waiting rooms", filename: "q-tessaly-waiting.pdf", heading: "", clauses: [], from: acceptance, sent: d(4, 15), expiresIn: 9, parties: [{ name: "Theo Marsh", email: "theo@tessaly-clinics.example", bind: "Client signer", did: "open", viewed: d(2, 9), reminders: [d(1, 15)] }] });
  await build({
    owner: ruth, title: "Maintenance and returns agreement: Brennow Textiles", filename: "returns-brennow.pdf", heading: "Maintenance and Returns Agreement", ordering: "sequential",
    clauses: ["Larkmoor Supply Co. collects and replaces damaged racking components within five working days of a report.", "Returns of unused stock are accepted within sixty days, at the price paid less a ten percent restocking charge.", "Signed by Brennow, then countersigned by Larkmoor's account manager."],
    sent: d(4, 10), expiresIn: 10,
    parties: [{ name: "Hana Sato", email: "hana@brennow-textiles.example", company: "Brennow Textiles", did: "sign", viewed: d(4, 11), at: d(3, 14) }, ru()],
  });
  await build({
    owner: ruth, title: "Credit account application: Velmora Logistics", filename: "credit-velmora.pdf", heading: "Credit Account Application",
    clauses: ["Velmora Logistics applies for a thirty-day credit account with Larkmoor Supply Co., limit $40,000.", "Withdrawn: the registered company number on the form was wrong.", "A corrected application will be sent."],
    sent: d(13, 11), end: { kind: "void", at: d(12, 9), reason: "Wrong company number on the form. Will reissue once Nina confirms it." },
    parties: [{ name: "Nina Hale", email: "nina@velmora-logistics.example", company: "Velmora Logistics" }],
  });
  await build({
    owner: ruth, title: "Installation terms: Tessaly Clinics (draft)", filename: "install-tessaly.pdf", heading: "Installation Terms",
    clauses: ["Larkmoor's fitters install the seating and shelving outside clinic hours, one waiting room per evening.", "Draft: dates depend on the clinic's closing schedule.", "Not yet sent."],
    created: d(1, 11), parties: [{ name: "Theo Marsh", email: "theo@tessaly-clinics.example", company: "Tessaly Clinics" }],
  });
  await build({
    owner: ruth, title: "Returns authorisation: Quillbrook Foods", filename: "returns-quillbrook.pdf", heading: "Returns Authorisation",
    clauses: ["Larkmoor Supply Co. authorises the return of two dented cold-room shelving frames from order LS-2012.", "A credit note follows on receipt. Collection is booked by Larkmoor.", "Authorised by Quillbrook's buyer."],
    sent: d(22, 10), parties: [{ name: "Priya Nand", email: "priya@quillbrook-foods.example", company: "Quillbrook Foods", did: "sign", at: d(21, 9) }],
  });

  // Jonah's: delivery, suppliers and the warehouse.
  await build({ owner: jonah, title: "Delivery receipt: Brennow Textiles, order LS-2038", filename: "dr-ls2038.pdf", heading: "", clauses: [], from: receipt, sent: d(38, 8), archive: true, parties: [{ name: "Hana Sato", email: "hana@brennow-textiles.example", bind: "Receiver", did: "sign", at: d(38, 10), fill: { "Condition on arrival": "Complete, no damage" } }] });
  await build({ owner: jonah, title: "Delivery receipt: Brennow Textiles, order LS-2102", filename: "dr-ls2102.pdf", heading: "", clauses: [], from: receipt, sent: d(1, 9), expiresIn: 2, parties: [{ name: "Hana Sato", email: "hana@brennow-textiles.example", bind: "Receiver", did: "open", viewed: d(1, 10), reminders: [d(0, 8)] }] });
  await build({ owner: jonah, title: "Delivery receipt: Quillbrook Foods, order LS-2019", filename: "dr-ls2019.pdf", heading: "", clauses: [], from: receipt, sent: d(26, 8), parties: [{ name: "Priya Nand", email: "priya@quillbrook-foods.example", bind: "Receiver", did: "sign", at: d(26, 11), fill: { "Condition on arrival": "Damaged, see note", Note: "Two shelving frames dented on the corner. Photos attached to the support ticket." } }] });
  await build({
    owner: jonah, title: "Supplier agreement: Northgate Steel Works", filename: "supplier-northgate.pdf", heading: "Supplier Agreement", ordering: "sequential",
    clauses: ["Northgate Steel Works supplies Larkmoor Supply Co. with pallet racking steel at the agreed rate card,", "lead time ten working days, quarterly price review. Larkmoor pays net 45.", "Signed by Northgate's sales director, then by Larkmoor's operations lead."],
    sent: d(52, 9), parties: [{ name: "Marta Oyelaran", email: "marta@northgate-steel.example", company: "Northgate Steel Works", did: "sign", viewed: d(52, 10), at: d(51, 14) }, jo({ did: "sign", at: d(50, 9) })],
  });
  await build({
    owner: jonah, title: "Haulage framework: Pennine Freight Partners", filename: "haulage-pennine.pdf", heading: "Haulage Framework Agreement",
    clauses: ["Pennine Freight Partners carries Larkmoor Supply Co.'s pallet deliveries on a rate card, two-day lead time.", "Fuel surcharge reviewed monthly against the published index.", "Declined by the carrier."],
    sent: d(12, 9), parties: [{ name: "Callum Reid", email: "callum@pennine-freight.example", company: "Pennine Freight Partners", did: "decline", at: d(11, 10), reason: "The monthly fuel surcharge clause is not acceptable. We will send our own terms." }],
  });
  await build({
    owner: jonah, title: "Warehouse safety policy 2027", filename: "warehouse-policy.pdf", heading: "Warehouse Safety Policy",
    clauses: ["Everyone who works in or visits the Larkmoor warehouse follows the pallet racking load rules,", "the forklift exclusion zones, and the rule that no one climbs racking. Incidents are reported the same day.", "Signed by each person every January."],
    sent: d(3, 9), expiresIn: 11,
    parties: [jo({ did: "sign", at: d(3, 9.5) }), ru({ did: "sign", viewed: d(3, 13), at: d(2, 10) }), me({ viewed: d(1, 8), did: "open" }), { name: "Compliance file", email: "compliance@example.com", role: "cc" }],
  });
  await build({
    owner: jonah, title: "Purchase approval: pallet racking stock, Q1", filename: "purchase-approval.pdf", heading: "Purchase Approval", ordering: "sequential",
    clauses: ["Larkmoor Supply Co. orders 480 pallet racking uprights and 960 beams from Northgate Steel Works for first-quarter stock.", "Value $58,400. Approved by the sales lead before the supplier is asked to confirm.", "The supplier confirms and signs once approval is given."],
    sent: d(2, 11), expiresIn: 8,
    parties: [{ ...me({ role: "approver", did: "approve", viewed: d(2, 12), at: d(2, 14) }) }, { name: "Marta Oyelaran", email: "marta@northgate-steel.example", company: "Northgate Steel Works", did: "open", viewed: d(1, 9) }],
  });
  await build({
    owner: jonah, title: "Forklift hire quote: Dunmore Plant Hire", filename: "forklift-dunmore.pdf", heading: "Forklift Hire Quote",
    clauses: ["Dunmore Plant Hire supplies one reach truck for the warehouse extension, eight weeks from the start date.", "$410 a week, delivery and collection included.", "Quote open for seven days."],
    sent: d(21, 9), end: { kind: "expire", at: d(14, 9) }, parties: [{ name: "Gareth Dunmore", email: "gareth@dunmore-hire.example", company: "Dunmore Plant Hire" }],
  });
  await build({
    owner: jonah, title: "Supplier code of conduct: Northgate Steel Works (draft)", filename: "code-northgate.pdf", heading: "Supplier Code of Conduct",
    clauses: ["Northgate Steel Works confirms it meets Larkmoor's labour, safety and traceability requirements.", "Draft: legal is still reviewing clause four.", "Not yet sent."],
    created: d(1, 15), parties: [{ name: "Marta Oyelaran", email: "marta@northgate-steel.example", company: "Northgate Steel Works" }],
  });

  // A bulk send: the price book out to seven customers, one row that never became a document.
  const batchTitle = "Price book acknowledgement";
  const [batch] = await db.select().from(bulkBatches).where(eq(bulkBatches.title, batchTitle)).limit(1);
  const batchId = batch?.id ?? newId("bbt");
  if (!batch) {
    await db.insert(bulkBatches).values({
      id: batchId, templateId: pricebook.id, title: batchTitle, createdBy: tamsin.id, totalCount: 7, failedCount: 1,
      failures: [{ row: 7, error: "Row 7: the signer's email address is not valid" }], createdAt: d(9, 10),
    });
  }
  const customers: Array<[string, string, string, Partial<Party>]> = [
    ["Orrinfield Motors", "Grace Oduya", "grace@orrinfield-motors.example", { did: "sign", at: d(8, 15) }],
    ["Quillbrook Foods", "Priya Nand", "priya@quillbrook-foods.example", { did: "sign", at: d(8, 11) }],
    ["Brennow Textiles", "Hana Sato", "hana@brennow-textiles.example", { did: "sign", at: d(9, 11.5) }],
    ["Tessaly Clinics", "Theo Marsh", "theo@tessaly-clinics.example", { did: "sign", at: d(7, 12) }],
    ["Harnwick Events", "Lucas Brandt", "lucas@harnwick-events.example", { did: "open", viewed: d(6, 10) }],
    ["Velmora Logistics", "Nina Hale", "nina@velmora-logistics.example", {}],
  ];
  for (const [row, [company, name, address, did]] of customers.entries()) {
    await build({ owner: tamsin, title: `Price book acknowledgement: ${company}`, filename: "pb.pdf", heading: "", clauses: [], from: pricebook, sent: d(9, 10), expiresIn: 5, bulk: { id: batchId, row }, parties: [{ name, email: address, bind: "Client signer", ...did }] });
  }

  // The address book follows what was sent, for each of the three.
  for (const person of [tamsin, ruth, jonah]) await dateContacts(person.id);
  // The bell has history: what is older than three days has been read.
  await db.execute(dsql`update inbox_notices set read_at = created_at + interval '2 hours' where read_at is null and created_at < now() - interval '3 days'`);

  // A webhook the company paused and a read-only key a reporting tool uses, with what each last did.
  const hookUrl = "https://hooks.example.com/larkmoor/signatures";
  const [hook] = await db.select({ id: webhooks.id }).from(webhooks).where(eq(webhooks.url, hookUrl)).limit(1);
  if (!hook) {
    const hookId = newId("wbh");
    await db.insert(webhooks).values({ id: hookId, url: hookUrl, secret: `whsec_${sha256Hex("larkmoor demo webhook").slice(0, 32)}`, events: ["document.completed", "document.declined", "document.expired"], enabled: false, createdBy: tamsin.id, createdAt: d(40, 10) });
    const sample = [["document.completed", "Supply agreement: Brennow Textiles", 200, d(42, 10)], ["document.completed", "Mutual NDA: Quillbrook Foods", 200, d(16, 10)], ["document.declined", "Haulage framework: Pennine Freight Partners", 500, d(11, 10)]] as const;
    for (const [event, title, statusCode, when] of sample) {
      await db.insert(webhookDeliveries).values({ id: newId("dlv"), webhookId: hookId, event, payload: { event, document: { title } }, attempt: 1, statusCode, responseSnippet: statusCode === 200 ? "ok" : "upstream timeout", deliveredAt: when, createdAt: when });
    }
  }
  const readKey = sha256Hex("larkmoor-demo-reporting-read-only-key");
  await db.insert(apiKeys).values({ id: newId("key"), label: "Weekly reporting (read only)", digestSha256: readKey, createdBy: tamsin.id, scope: "read", lastUsedAt: hoursAgo(20), createdAt: d(35, 9) }).onConflictDoNothing();
}

async function main(): Promise<void> {
  const email = process.env.DEMO_EMAIL;
  const password = process.env.DEMO_PASSWORD;
  const apiKey = process.env.DEMO_CORSAC_API_KEY;
  if (!email || !password || !apiKey?.startsWith("csk_")) throw new Error("DEMO_EMAIL, DEMO_PASSWORD and a csk_ DEMO_CORSAC_API_KEY are required");
  if (await needsSetup(db)) {
    await bootstrapAdmin(db, { email, name: VISITOR, password });
    console.log(`  + admin ${email}`);
  }
  const [found] = await db.select().from(users).where(eq(users.email, email.trim().toLowerCase())).limit(1);
  if (!found) throw new Error(`${email} is not a user here`);
  // The demo person goes by the same name in every app (a demo first seeded before had "Demo User").
  if (found.name !== VISITOR) await db.update(users).set({ name: VISITOR }).where(eq(users.id, found.id));
  const admin = { ...found, name: VISITOR };

  // Larkmoor shares new paper with its members, so a member, Your agent included, reads it as the demo person does.
  // A demo first started before this kept the column's default (admins only): its seeded paper moves too, once.
  if ((await getInstanceSettings(db)).defaultSharing !== "org") {
    await updateInstanceSettings(db, { defaultSharing: "org" });
    const held = await db.select({ id: documents.id }).from(documents).where(and(eq(documents.ownerId, admin.id), isNull(documents.deletedAt)));
    for (const doc of held) await setDocumentVisibility(db, admin, doc.id, "org");
    console.log(`  + paper shared with members (${held.length} already here)`);
  }

  // Published like the demo password: the key Fennec drafts and sends deal paper with. The digest is
  // the key store's own (sha256 of the plaintext), so verifyBearer finds it.
  const key = await db
    .insert(apiKeys)
    .values({ id: newId("key"), label: "Fennec deal paper (demo)", digestSha256: sha256Hex(apiKey), createdBy: admin.id, scope: "full" })
    .onConflictDoNothing()
    .returning({ id: apiKeys.id });
  if (key[0]) console.log("  + API key for Fennec");

  if ((await db.select({ id: documents.id }).from(documents).limit(1)).length > 0) {
    console.log("  the story's documents already exist, topping up the rest");
    await seedMore({ id: admin.id, name: admin.name, email: admin.email });
    await sql.end({ timeout: 5 });
    return;
  }

  const nda = await ndaTemplate(admin.id);
  await retime(nda.id, { created: new Date(now - 60 * DAY) });
  const ndaFor = async (company: string, name: string, address: string, when: Moments) => {
    const { id } = await instantiate(db, nda.id, {
      ownerId: admin.id,
      title: `Mutual NDA: ${company}`,
      bindings: [{ roleName: SIGNER_ROLE, name, email: address }],
      prefill: { [nda.counterparty]: { value: company, readOnly: true }, [nda.effective]: { value: dateOf(when.sent!), readOnly: true } },
    });
    await sendDocument(db, id);
    if (when.signed) await signAsCounterparty(id, name, dateOf(when.signed));
    else await openAsCounterparty(id);
    await retime(id, when);
    if (when.signed) await seal(id);
    console.log(`  + NDA ${company} (${when.signed ? "signed" : "sent, opened, waiting"})`);
  };
  // The order the story happened in. Velmora's NDA went out before Nina told Larkmoor on the phone that her legal
  // team had it (Cape, three days ago); Tessaly signed before Theo sent the floor plans (Cape, two days ago);
  // Harnwick's went out two days ago, before this week's call about the seating.
  await ndaFor("Orrinfield Motors", "Grace Oduya", "grace@orrinfield-motors.example", { sent: new Date(now - 30 * DAY), signed: new Date(now - 29 * DAY + 3 * HOUR) });
  await ndaFor("Quillbrook Foods", "Priya Nand", "priya@quillbrook-foods.example", { sent: new Date(now - 17 * DAY), signed: new Date(now - 16 * DAY + 2 * HOUR) });
  await ndaFor("Velmora Logistics", "Nina Hale", "nina@velmora-logistics.example", { sent: hoursAgo(100), viewed: at(3, 9.5) });
  await ndaFor("Tessaly Clinics", "Theo Marsh", "theo@tessaly-clinics.example", { sent: hoursAgo(92), signed: at(3, 15) });
  await ndaFor("Harnwick Events", "Lucas Brandt", "lucas@harnwick-events.example", { sent: at(2, 11), viewed: at(2, 15) });

  // Brennow's annual supply contract, won six weeks ago: the contract its deal in Fennec closed on.
  const brennow = await createDocument(db, {
    ownerId: admin.id,
    title: "Supply agreement: Brennow Textiles",
    pdf: {
      bytes: await pdf(
        "Supply Agreement",
        [
          "Larkmoor Supply Co. supplies Brennow Textiles with pallet racking, shelving and handling gear",
          "for twelve months, at the price book less the annual supply contract discount.",
          "Brennow's own crew installs. Invoices net 30, a purchase order number on each.",
        ],
        [
          ["Signed for Brennow Textiles:", 61, 300],
          ["Date:", 355, 300],
        ],
      ),
      filename: "supply-agreement-brennow.pdf",
    },
  });
  const hana = await addRecipient(db, brennow.id, { name: "Hana Sato", email: "hana@brennow-textiles.example", role: "signer", orderIndex: 1 });
  await addField(db, brennow.id, { recipientId: hana.id, type: "signature", page: 1, x: 0.1, y: 0.635, w: 0.32, h: 0.06, required: true });
  await addField(db, brennow.id, { recipientId: hana.id, type: "date", page: 1, x: 0.62, y: 0.64, w: 0.18, h: 0.04, required: true });
  await sendDocument(db, brennow.id);
  const brennowSigned = new Date(now - 42 * DAY - 3 * HOUR);
  await signAsCounterparty(brennow.id, "Hana Sato", dateOf(brennowSigned));
  await retime(brennow.id, { sent: new Date(now - 45 * DAY), signed: brennowSigned });
  await seal(brennow.id);
  console.log("  + supply agreement Brennow Textiles (signed)");

  // Drafted after last week's call with Grace on the payment terms (Arctic, eight days ago).
  const draft = await createDocument(db, {
    ownerId: admin.id,
    title: "Supply agreement: Orrinfield Motors (draft)",
    pdf: {
      bytes: await pdf(
        "Supply Agreement",
        ["Workshop fit-out: benches, racking and tool storage.", "Payment 30% on order, 70% on completion. One bay at a time over three weeks.", "Draft, not yet sent."],
        [["Signed:", 61, 260]],
      ),
      filename: "supply-agreement-orrinfield.pdf",
    },
  });
  await retime(draft.id, { created: at(7, 10) });
  console.log("  + supply agreement Orrinfield Motors (draft)");
  await dateContacts(admin.id);
  await seedMore({ id: admin.id, name: admin.name, email: admin.email });
  await sql.end({ timeout: 5 });
}

main().catch(async (err) => {
  console.error(err);
  await sql.end({ timeout: 5 });
  process.exit(1);
});
