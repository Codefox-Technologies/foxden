import { PDFDocument, StandardFonts, rgb } from "@cantoo/pdf-lib";
import { and, eq, like } from "drizzle-orm";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { canonicalEventBytes, genesisHash, hashEvent, type EventActor } from "@/lib/audit/log";
import { eventPayloadSchemas, type EventType } from "@/lib/audit/events";
import type { Db, DbOrTx } from "@/lib/db/client";
import { auditEvents, documents, fields, notifications, recipients, users } from "@/lib/db/schema";
import { rememberContact } from "@/lib/documents/contacts";
import { ingestPdf } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { putObject } from "@/lib/storage";

// What a new playground visitor finds in their own Corsac: a desk that looks lived in. Every state
// a document can be in (a draft ready to send, out for signature, half signed, completed, declined,
// voided) and two templates, each with a believable trail of who did what and when. It is the
// person's own and private like everything else here, and goes with the rest after the retention
// window (the oldest row is nine days old, inside any window the playground runs).
//
// Written as rows, not through the services: the services take the visitor's daily upload and
// send allowances, refuse any address but their own, and queue invitation, reminder and seal mail.
// A sample must cost the visitor nothing and mail nobody. The other people on these documents use
// example.com addresses (reserved, never delivered), and nothing here reminds anyone
// (`reminder_cadence_days` is 0). The audit trail is hash-chained exactly as `appendEvent` would
// chain it, only with the sample's own timestamps, so `verifyChain` passes on every document.

/**
 * Every sample's `source_filename` starts with this. The samples are terminal rows with no sealed
 * revision and no seal job on purpose (sealing one would mail its people), so the hourly seal
 * re-arm reads this prefix to leave them alone.
 */
export const PLAYGROUND_SAMPLE_PREFIX = "playground-sample-";
/** Bumped when the samples change, so a returning visitor is not given a second set. */
const SEED_MARK = `${PLAYGROUND_SAMPLE_PREFIX}v2`;

const HOUR = 3_600_000;

interface Paper {
  title: string;
  heading: string;
  body: string[];
}

export async function samplePdf(paper: Pick<Paper, "heading" | "body"> = PAPERS.nda): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText(paper.heading, { x: 56, y: 720, size: 20, font: bold, color: rgb(0.1, 0.1, 0.1) });
  paper.body.forEach((line, i) => page.drawText(line, { x: 56, y: 680 - i * 18, size: 11, font, color: rgb(0.15, 0.15, 0.15) }));
  for (const [x, label] of [[56, "Signature"], [340, "Date"]] as const) {
    page.drawText(label, { x, y: 330, size: 10, font: bold });
    page.drawLine({ start: { x, y: 320 }, end: { x: x + (x === 56 ? 224 : 180), y: 320 }, thickness: 0.8, color: rgb(0.3, 0.3, 0.3) });
  }
  page.drawText("Sample document for the Foxden playground.", { x: 56, y: 60, size: 8, font, color: rgb(0.5, 0.5, 0.5) });
  return Buffer.from(await pdf.save());
}

const PAPERS = {
  nda: {
    title: "Mutual NDA",
    heading: "Mutual Non-Disclosure Agreement",
    body: [
      "This Mutual Non-Disclosure Agreement is made between the two parties named below, who wish",
      "to explore a possible business relationship and may share confidential information.",
      "",
      "1. Each party will keep the other's confidential information private and use it only to",
      "   evaluate the relationship.",
      "2. Confidential information does not include anything already public, or independently developed.",
      "3. These duties last two years from the date of signing.",
      "4. Either party may end the discussions at any time, and will return or destroy shared",
      "   material on request.",
    ],
  },
  consulting: {
    title: "Consulting agreement: Northwind Labs",
    heading: "Consulting Services Agreement",
    body: [
      "Northwind Labs engages the Consultant to advise on its customer onboarding programme.",
      "",
      "1. Scope: a six-week review of the onboarding flow, with a written report and two workshops.",
      "2. Fees: 18,000 EUR, invoiced in two equal parts at the start and on delivery of the report.",
      "3. The Consultant keeps ownership of their methods; Northwind Labs owns the report.",
      "4. Either party may end this agreement with ten working days' written notice.",
    ],
  },
  offer: {
    title: "Offer letter: Sam Rivera",
    heading: "Offer of Employment",
    body: [
      "Dear Sam,",
      "",
      "We are delighted to offer you the role of Senior Product Designer, starting on 2 February.",
      "",
      "Salary: 72,000 EUR a year, paid monthly. Holiday: 27 days plus public holidays.",
      "Location: hybrid, with two days a week in the Lisbon studio.",
      "",
      "Please sign below to accept. We are looking forward to working with you.",
    ],
  },
  dpa: {
    title: "Data processing agreement: Acme Cloud",
    heading: "Data Processing Agreement",
    body: [
      "This agreement sets out how Acme Cloud processes personal data on the Customer's behalf.",
      "",
      "1. Acme Cloud processes personal data only on documented instructions from the Customer.",
      "2. Staff with access are bound by confidentiality.",
      "3. Sub-processors are listed in Annex 2; the Customer is told 30 days before any change.",
      "4. Personal data is deleted or returned within 30 days of the end of the service.",
    ],
  },
  lease: {
    title: "Office lease renewal, 4th floor",
    heading: "Lease Renewal",
    body: [
      "The Landlord and the Tenant agree to renew the lease of the 4th floor office suite.",
      "",
      "1. Term: three years from 1 April.",
      "2. Rent: 6,400 EUR a month, reviewed each year in line with inflation.",
      "3. The Tenant may end the lease after 24 months with six months' notice.",
    ],
  },
  sponsorship: {
    title: "Event sponsorship: Product Summit",
    heading: "Sponsorship Agreement",
    body: [
      "The Sponsor will support the Product Summit as a Gold partner.",
      "",
      "1. Fee: 12,000 EUR, due 30 days before the event.",
      "2. Benefits: a booth, two speaking slots and logo placement on all event material.",
    ],
  },
  contractor: {
    title: "Contractor agreement",
    heading: "Independent Contractor Agreement",
    body: [
      "The Client engages the Contractor for the project described in the attached statement of work.",
      "",
      "1. The Contractor is independent and not an employee of the Client.",
      "2. Fees and milestones are set out in the statement of work.",
      "3. Work product is assigned to the Client on payment.",
      "4. Either party may end this agreement with 14 days' written notice.",
    ],
  },
} satisfies Record<string, Paper>;

type Role = "signer" | "approver" | "viewer" | "cc";

interface Person {
  name: string;
  email: string;
  role?: Role;
  roleName?: string;
  /** Hours ago, or undefined when it has not happened. */
  viewed?: number;
  completed?: number;
  declined?: { hoursAgo: number; reason: string };
}

interface Sample {
  paper: Paper;
  kind?: "document" | "template";
  createdHoursAgo: number;
  sentHoursAgo?: number;
  completedHoursAgo?: number;
  voided?: { hoursAgo: number; reason: string };
  /** Hours ago the visitor put it in the archive. */
  archivedHoursAgo?: number;
  /** The visitor signs it themselves (the draft they are invited to send). */
  people: Array<Person | "self">;
  fromTemplate?: string;
}

const SAMPLES: Record<string, Sample> = {
  ndaTemplate: {
    paper: { ...PAPERS.nda, title: "Mutual NDA" },
    kind: "template",
    createdHoursAgo: 9 * 24,
    people: [{ name: "", email: "", roleName: "Counterparty" }],
  },
  contractorTemplate: {
    paper: PAPERS.contractor,
    kind: "template",
    createdHoursAgo: 8 * 24,
    people: [
      { name: "", email: "", roleName: "Contractor" },
      { name: "", email: "", roleName: "Client" },
    ],
  },
  draft: {
    paper: { ...PAPERS.nda, title: "Mutual NDA: send it to yourself" },
    createdHoursAgo: 1,
    people: ["self"],
    fromTemplate: "ndaTemplate",
  },
  partly: {
    paper: PAPERS.consulting,
    createdHoursAgo: 3 * 24,
    sentHoursAgo: 3 * 24 - 2,
    people: [
      { name: "Jordan Lee", email: "jordan.lee@example.com", viewed: 50, completed: 49 },
      { name: "Taylor Brooks", email: "taylor@northwind.example.com", viewed: 20 },
    ],
  },
  out: {
    paper: PAPERS.offer,
    createdHoursAgo: 2 * 24,
    sentHoursAgo: 2 * 24 - 1,
    people: [
      { name: "Sam Rivera", email: "sam.rivera@example.com", viewed: 30 },
      { name: "Priya Nair", email: "priya.nair@example.com", role: "cc" },
    ],
  },
  completed: {
    paper: PAPERS.dpa,
    createdHoursAgo: 6 * 24,
    sentHoursAgo: 6 * 24 - 3,
    completedHoursAgo: 4 * 24,
    people: [
      { name: "Maya Chen", email: "maya.chen@example.com", viewed: 5 * 24, completed: 5 * 24 - 1 },
      { name: "Daniel Okafor", email: "daniel@acmecloud.example.com", viewed: 4 * 24 + 2, completed: 4 * 24 },
    ],
  },
  ndaSigned: {
    paper: { ...PAPERS.nda, title: "Mutual NDA: Bluebird Studio" },
    createdHoursAgo: 7 * 24,
    sentHoursAgo: 7 * 24 - 1,
    completedHoursAgo: 6 * 24,
    people: [{ name: "Alex Morgan", email: "alex@bluebird.example.com", roleName: "Counterparty", viewed: 6 * 24 + 4, completed: 6 * 24 }],
    fromTemplate: "ndaTemplate",
  },
  declined: {
    paper: PAPERS.lease,
    createdHoursAgo: 5 * 24,
    sentHoursAgo: 5 * 24 - 2,
    people: [
      { name: "Chris Walker", email: "chris.walker@example.com", viewed: 4 * 24, declined: { hoursAgo: 4 * 24 - 1, reason: "We need the break clause at 18 months, not 24. Happy to sign a revised version." } },
    ],
  },
  archived: {
    paper: { ...PAPERS.nda, title: "Mutual NDA: Harbor & Co (last year)" },
    createdHoursAgo: 12 * 24,
    sentHoursAgo: 12 * 24 - 1,
    completedHoursAgo: 11 * 24,
    archivedHoursAgo: 10 * 24,
    people: [{ name: "Jamie Cole", email: "jamie@harbor.example.com", roleName: "Counterparty", viewed: 11 * 24 + 3, completed: 11 * 24 }],
    fromTemplate: "ndaTemplate",
  },
  voided: {
    paper: PAPERS.sponsorship,
    createdHoursAgo: 8 * 24,
    sentHoursAgo: 8 * 24 - 2,
    voided: { hoursAgo: 7 * 24, reason: "Superseded by the revised Gold package." },
    people: [{ name: "Robin Park", email: "robin.park@example.com", viewed: 7 * 24 + 6 }],
  },
};

/** The sample events of one document, in order, each with its own time. */
type Trail = Array<{ type: EventType; at: Date; payload: Record<string, unknown>; actor?: EventActor }>;

async function writeTrail(tx: DbOrTx, documentId: string, trail: Trail): Promise<void> {
  let prevHash = genesisHash(documentId);
  const ordered = [...trail].sort((a, b) => a.at.getTime() - b.at.getTime());
  for (const [i, e] of ordered.entries()) {
    const payload = JSON.parse(JSON.stringify(e.payload)) as Record<string, unknown>;
    eventPayloadSchemas[e.type].parse(payload);
    const record = {
      documentId, seq: i + 1, type: e.type, ts: e.at.toISOString(),
      actorName: e.actor?.name ?? null, actorEmail: e.actor?.email ?? null,
      authMethod: e.actor?.authMethod ?? null, ip: null, userAgent: null,
      presentedStateHash: null, payload,
    };
    const canonicalBytes = canonicalEventBytes(record);
    const eventHash = hashEvent(prevHash, canonicalBytes);
    await tx.insert(auditEvents).values({
      id: newId("evt"), documentId, seq: record.seq, type: e.type, payload, canonicalBytes,
      actorName: record.actorName, actorEmail: record.actorEmail, authMethod: record.authMethod,
      ip: null, userAgent: null, presentedStateHash: null, prevHash, eventHash, createdAt: e.at,
    });
    prevHash = eventHash;
  }
}

/** True once this visitor has the current samples. */
async function seeded(dbx: Db, ownerId: string): Promise<boolean> {
  const [row] = await dbx.select({ id: documents.id }).from(documents)
    .where(and(eq(documents.ownerId, ownerId), like(documents.sourceFilename, `${SEED_MARK}-%`))).limit(1);
  return !!row;
}

export async function seedPlaygroundCorsac(dbx: Db, ownerId: string, now = Date.now()): Promise<void> {
  if (await seeded(dbx, ownerId)) return;
  const [owner] = await dbx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, ownerId)).limit(1);
  if (!owner) return;
  const self: Person = { name: owner.name?.trim() || "You", email: owner.email };
  const ago = (hours: number) => new Date(now - hours * HOUR);
  const ids: Record<string, string> = {};

  for (const [key, s] of Object.entries(SAMPLES)) {
    const bytes = await samplePdf(s.paper);
    const { pageCount, sha256 } = await ingestPdf(bytes);
    const id = newId("doc");
    ids[key] = id;
    const sourceKey = `originals/${id}.pdf`;
    const kind = s.kind ?? "document";
    const created = ago(s.createdHoursAgo);
    const sent = s.sentHoursAgo === undefined ? null : ago(s.sentHoursAgo);
    const declinedBy = s.people.find((p): p is Person => p !== "self" && !!p.declined);
    await dbx.transaction(async (tx) => {
      await tx.insert(documents).values({
        id, kind, title: s.paper.title, ownerId, visibility: "private",
        sourceFileKey: sourceKey, sourceFilename: `${SEED_MARK}-${key}.pdf`, sourceSha256: sha256, pageCount,
        consentTextVersion: 1, reminderCadenceDays: 0,
        templateId: s.fromTemplate ? ids[s.fromTemplate] ?? null : null,
        sentAt: sent,
        completedAt: s.completedHoursAgo === undefined ? null : ago(s.completedHoursAgo),
        declinedAt: declinedBy?.declined ? ago(declinedBy.declined.hoursAgo) : null,
        voidedAt: s.voided ? ago(s.voided.hoursAgo) : null,
        archivedAt: s.archivedHoursAgo === undefined ? null : ago(s.archivedHoursAgo),
        archivedBy: s.archivedHoursAgo === undefined ? null : ownerId,
        createdAt: created,
      });
      await putObject(sourceKey, bytes);
      // The visitor made and sent every sample, as the chain of a real one would say.
      const sender: EventActor = { name: self.name, email: self.email };
      const trail: Trail = [{ type: "created", at: created, payload: { kind }, actor: sender }];
      let order = 0;
      for (const entry of s.people) {
        const p = entry === "self" ? self : entry;
        const role: Role = p.role ?? "signer";
        const participant = role !== "cc";
        const rid = newId("rcp");
        const actor: EventActor = { name: p.name, email: p.email, authMethod: "email_link" };
        await tx.insert(recipients).values({
          id: rid, documentId: id, name: p.name, email: p.email, role,
          orderIndex: participant ? ++order : null,
          signingToken: participant ? newToken() : null,
          roleName: p.roleName ?? null,
          sentAt: sent,
          openedAt: p.viewed === undefined ? null : ago(p.viewed + 0.05),
          viewedAt: p.viewed === undefined ? null : ago(p.viewed),
          completedAt: p.completed === undefined ? null : ago(p.completed),
          declinedAt: p.declined ? ago(p.declined.hoursAgo) : null,
          declineReason: p.declined?.reason ?? null,
        });
        if (p.email && kind === "document" && entry !== "self") await rememberContact(tx, ownerId, p);
        if (!participant) continue;
        // A signature and a date beside it, on the lines the page draws.
        const done = p.completed === undefined ? null : ago(p.completed);
        await tx.insert(fields).values([
          { id: newId("fld"), documentId: id, recipientId: rid, type: "signature", page: 1, x: 0.09, y: 0.545, w: 0.36, h: 0.05, required: true, insertedAt: done },
          { id: newId("fld"), documentId: id, recipientId: rid, type: "date", page: 1, x: 0.555, y: 0.555, w: 0.25, h: 0.04, required: true,
            value: done ? done.toISOString().slice(0, 10) : null, insertedAt: done },
        ]);
        if (sent) trail.push({ type: "sent", at: sent, payload: { recipientId: rid, email: p.email }, actor: sender });
        if (p.viewed !== undefined) {
          trail.push({ type: "link_opened", at: ago(p.viewed + 0.05), payload: { recipientId: rid }, actor });
          trail.push({ type: "viewed", at: ago(p.viewed), payload: { recipientId: rid }, actor });
        }
        if (p.completed !== undefined) {
          trail.push({ type: "consent_accepted", at: ago(p.completed + 0.1), payload: { recipientId: rid, consentTextVersion: 1 }, actor });
          trail.push({ type: "signature_adopted", at: ago(p.completed + 0.05), payload: { recipientId: rid, mode: "type" }, actor });
          trail.push({ type: "recipient_completed", at: ago(p.completed), payload: { recipientId: rid }, actor });
        }
        if (p.declined) trail.push({ type: "declined", at: ago(p.declined.hoursAgo), payload: { recipientId: rid, reason: p.declined.reason }, actor });
      }
      if (s.completedHoursAgo !== undefined) trail.push({ type: "completed", at: ago(s.completedHoursAgo), payload: {} });
      if (s.voided) trail.push({ type: "voided", at: ago(s.voided.hoursAgo), payload: { reason: s.voided.reason }, actor: sender });
      await writeTrail(tx, id, trail);
    });
  }

  // The bell: what signers did while the visitor was away; the oldest already read.
  const bell: Array<{ event: string; doc: string; actor: string | null; hoursAgo: number; read: boolean }> = [
    { event: "recipient.signed", doc: "partly", actor: "Jordan Lee", hoursAgo: 49, read: false },
    { event: "recipient.declined", doc: "declined", actor: "Chris Walker", hoursAgo: 4 * 24 - 1, read: false },
    { event: "document.completed", doc: "completed", actor: null, hoursAgo: 4 * 24, read: true },
  ];
  await dbx.insert(notifications).values(bell.map((n) => ({
    id: newId("ntf"), userId: ownerId, event: n.event, documentId: ids[n.doc]!, documentTitle: SAMPLES[n.doc]!.paper.title,
    actorName: n.actor, readAt: n.read ? ago(n.hoursAgo - 1) : null, createdAt: ago(n.hoursAgo),
  })));
}

