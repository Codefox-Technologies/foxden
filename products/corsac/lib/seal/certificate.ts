import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asc, eq } from "drizzle-orm";
import pdfmake from "pdfmake";
import type { CanvasElement, Column, Content, TDocumentDefinitions } from "pdfmake/interfaces";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { auditEvents, documents, fields, recipients } from "@/lib/db/schema";
import { isParticipantRole, ROLE_LABELS, type RecipientRole } from "@/lib/documents/roles";
import { deriveStatus, type DocumentStatus } from "@/lib/lifecycle";
import { getObject } from "@/lib/storage";

/**
 * Certificate of completion (spec §7), laid out as an audit log: a document
 * block, one party block per recipient, then the event log. Every value is
 * DERIVED from audit_events — one ordered read folded into party blocks and
 * log rows — never recomputed from live rows: the certificate cites what the
 * evidence chain recorded, timestamps included. Only identity/config data
 * (title, source hash, recipient roster, field labels, signature PNGs) comes
 * from rows.
 */

export interface RecipientCard {
  roleLabel: string;                  // template role name, else "Signer" / "CC"
  name: string;
  email: string;
  emailVerified: boolean | null;      // null = never entered the ceremony (CC, unsent)
  /** The method the signer actually exercised, as recorded on their completion; absent before they finish. */
  authentication?: string | null;
  ip: string | null;
  userAgent: string | null;
  /** "Name <email>" of the signer who passed this part on, when it was delegated (0028). */
  delegatedFrom?: string;
  fieldValues: { label: string; value: string }[];   // completed values, from the log
  signatures: { label: string; png: Buffer }[];
}

/** One event-log row: the time and the sentence the log prints for it. */
export interface CertificateEvent {
  at: Date;
  text: string;
}

export interface CertificateData {
  documentId: string; title: string; filename: string;
  status: DocumentStatus; testMode: boolean;
  outcomeReason: string | null;       // decline/void reason for terminal wording
  originalSha256: string; resultSha256: string;
  verifyUrl: string;
  recipients: RecipientCard[];
  events: CertificateEvent[];
  generatedAt: Date;
}

// Event log wording

/**
 * Per-field churn stays out of the log — a 30-field document would bury the
 * ceremony under 30 rows. The values themselves are printed in the party
 * blocks, and the events remain in the chain export either way.
 */
const LOG_EXCLUDED: ReadonlySet<string> = new Set(["field_completed", "field_cleared"]);

const contactLine = (c: { name: string; email: string }): string => `${c.name} <${c.email}>`;

/**
 * A saved signature needs a proved mailbox. On a document that asked for no
 * code, the proof was the signer's own account, and the log says so rather
 * than leaving a reader to wonder what stood in for the code.
 */
const signedIn = (payload: Record<string, unknown>): string =>
  payload.provedBy === "account" ? ", signed in to their account" : "";

/** A kept mark is a signature unless its event says initials (0041). */
const markWord = (payload: Record<string, unknown>): string =>
  payload.kind === "initials" ? "initials" : "signature";

/**
 * The person (or API key) an event's actor slot names, as " by …", for the
 * sender's acts the log attributes (create, send, contact edit, reminder, void).
 * Empty when the slot is: chains written before those carried an actor, and
 * the system's own acts (the next stage of a sequential document, a delegate's
 * invitation, the reminder sweep) never do.
 */
function byActor(actor: { name: string | null; email: string | null }): string {
  if (actor.name && actor.email) return ` by ${contactLine({ name: actor.name, email: actor.email })}`;
  const one = actor.name ?? actor.email;
  return one ? ` by ${one}` : "";
}

/** `who` is the recipient the event resolved to, when it resolved to one; `actor` is the event's actor slot. */
function eventText(
  type: string,
  payload: Record<string, unknown>,
  who: { name: string; email: string } | undefined,
  actor: { name: string | null; email: string | null },
): string {
  const to = who?.email ?? "recipient";
  switch (type) {
    case "created": return `Document created${byActor(actor)}`;
    // Not "Email sent": the mail events after it say what became of the message,
    // and on an instance with mail off nothing was emailed at all.
    case "sent": return `Invitation issued to ${payload.email ?? to}${byActor(actor)}`;
    case "email_accepted":
      return payload.relay
        ? `Email accepted for delivery to ${to} by relay ${payload.relay}`
        : `Email accepted for delivery to ${to}`;
    case "email_delivered": return `Email delivered to ${to}`;
    case "email_bounced": return `Email bounced for ${to}`;
    case "email_suppressed":
      return payload.reason === "mail_off"
        ? `Email not sent to ${to} (mail was off on this instance)`
        : `Email suppressed for ${to} (${payload.reason})`;
    case "link_opened": return `Email link clicked by ${to}`;
    case "viewed": return `Document viewed by ${to}`;
    case "consent_accepted": return `Electronic records consent accepted by ${to}`;
    case "otp_requested": return `Verification code sent to ${to}`;
    case "otp_verified": return `Email verified by ${to}`;
    case "otp_failed": return `Verification code failed for ${to} (${payload.attempts} attempts)`;
    case "recipient_authenticated": return `Access code accepted from ${to}`;
    case "access_code_failed": return `Access code failed for ${to} (${payload.attempts} attempts)`;
    case "access_code_set": return payload.reset ? `Access code reset for ${to}` : `Access code set for ${to}`;
    case "signature_adopted": return `Signature adopted by ${to}`;
    // Non-attributive on purpose. The chain can prove a saved mark was applied
    // in this verified session; it cannot prove the hand that first drew it was
    // here today, and the certificate is the document a court actually reads.
    case "signature_reused":
      return `Previously saved ${markWord(payload)} applied by ${to}${signedIn(payload)} (saved ${new Date(String(payload.savedAt)).toISOString().slice(0, 10)})`;
    case "signature_remembered":
      return `${to} chose to save ${payload.kind === "initials" ? "these initials" : "this signature"} for future documents${signedIn(payload)}`;
    case "signature_forgotten": return `${to} deleted their saved ${markWord(payload)}`;
    case "recipient_completed": return `Signing completed by ${to}`;
    case "recipient_approved": return `Approved by ${to}`;
    case "recipient_acknowledged": return `Document acknowledged as read by ${to}`;
    case "recipient_updated": {
      const { before, after } = payload as { before: { name: string; email: string }; after: { name: string; email: string } };
      return `Recipient updated${byActor(actor)}: ${contactLine(before)} → ${contactLine(after)}`;
    }
    case "recipient_delegated": {
      const { from, to: delegate, reason } = payload as {
        from: { name: string; email: string }; to: { name: string; email: string }; reason: string;
      };
      return `Signing delegated: ${contactLine(from)} → ${contactLine(delegate)} (reason: ${reason})`;
    }
    case "declined": return `Declined by ${to}: ${payload.reason}`;
    case "reminder_sent": return `Reminder issued to ${to}${byActor(actor)}`;
    case "voided":
      return payload.reason ? `Document voided${byActor(actor)}: ${payload.reason}` : `Document voided${byActor(actor)}`;
    case "expired": return "Document expired";
    case "completed": return "All recipients completed";
    case "sealed": return "Document sealed";
    case "timestamped": return "Trusted timestamp applied";
    case "timestamp_failed": return "Trusted timestamp could not be obtained";
    default: return type.replaceAll("_", " ");
  }
}

// Derivation

interface Fold {
  authMethod: string | null;
  emailVerified: boolean | null;
  ip: string | null;
  userAgent: string | null;
}

const emptyFold = (): Fold => ({ authMethod: null, emailVerified: null, ip: null, userAgent: null });

export async function buildCertificateData(
  dbx: DbOrTx,
  documentId: string,
  args: { vtoken: string; resultSha256: string },
): Promise<CertificateData> {
  const [doc] = await dbx.select().from(documents).where(eq(documents.id, documentId)).limit(1);
  if (!doc) throw new Error(`document not found: ${documentId}`);
  if (!doc.sourceSha256) throw new Error(`document has no source hash: ${documentId}`);

  const rcps = await dbx.select().from(recipients).where(eq(recipients.documentId, documentId));
  const flds = await dbx.select().from(fields).where(eq(fields.documentId, documentId));
  const events = await dbx
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.documentId, documentId))
    .orderBy(asc(auditEvents.seq));
  if (events.length === 0) throw new Error(`document has no audit events: ${documentId}`);

  const folds = new Map<string, Fold>(rcps.map((r) => [r.id, emptyFold()]));
  // Who a recipient row was at each point in the log. A delegation (0028)
  // swaps the identity on the same row, so an event from before it belongs to
  // the person named in `from`, not to whoever holds the row now. Seeded with
  // today's identity, and with the first delegation's `from` where there is one.
  const identity = new Map<string, { name: string; email: string }>(
    rcps.map((r) => [r.id, { name: r.name, email: r.email }]),
  );
  const rewound = new Set<string>();
  for (const e of events) {
    if (e.type !== "recipient_delegated") continue;
    const p = e.payload as { recipientId: string; from: { name: string; email: string } };
    if (rewound.has(p.recipientId)) continue;
    rewound.add(p.recipientId);
    identity.set(p.recipientId, p.from);
  }
  const byToken = new Map(rcps.filter((r) => r.signingToken).map((r) => [r.signingToken!, r.id]));
  // fieldId → the value the log last recorded for it (a clear removes it).
  const values = new Map<string, string>();
  const log: CertificateEvent[] = [];
  let outcomeReason: string | null = null;

  for (const e of events) {
    const p = e.payload as {
      recipientId?: string; subject?: string; reason?: string;
      fieldId?: string; value?: string;
    };
    // otp_* carry the signing token instead of a recipient id. Edits after
    // viewing are refused, so a rotated token is always the one the OTP was
    // exercised on.
    const recipientId = p.recipientId ?? (p.subject ? byToken.get(p.subject) : undefined);
    const f = recipientId ? folds.get(recipientId) : undefined;

    switch (e.type) {
      case "otp_verified":
        if (f) f.emailVerified = true;
        break;
      case "otp_failed":
        if (f && f.emailVerified === null) f.emailVerified = false;
        break;
      case "recipient_completed": // the cited event: IP/UA (founder ruling)
      case "recipient_approved": // an approver's and a viewer's act is cited the same way
      case "recipient_acknowledged":
        if (f) {
          f.ip = e.ip;
          f.userAgent = e.userAgent;
          f.authMethod = e.authMethod;
          if (f.emailVerified === null) f.emailVerified = false;
        }
        break;
      case "field_completed":
        if (p.fieldId) values.set(p.fieldId, p.value ?? "");
        break;
      case "field_cleared":
        if (p.fieldId) values.delete(p.fieldId);
        break;
      case "declined":
      case "voided":
        outcomeReason = p.reason ?? null;
        break;
    }

    if (!LOG_EXCLUDED.has(e.type)) {
      const who = recipientId ? identity.get(recipientId) : undefined;
      log.push({
        at: e.createdAt,
        text: eventText(e.type, e.payload, who, { name: e.actorName, email: e.actorEmail }),
      });
    }
    if (e.type === "recipient_delegated" && recipientId) {
      identity.set(recipientId, (e.payload as { to: { name: string; email: string } }).to);
    }
  }

  // Everyone with a turn first (send order, then id for determinism), then CCs.
  const orderOf = (r: { orderIndex: number | null }) => r.orderIndex ?? Number.MAX_SAFE_INTEGER;
  const signers = rcps
    .filter((r) => isParticipantRole(r.role))
    .sort((a, b) => orderOf(a) - orderOf(b) || a.id.localeCompare(b.id));
  const ccs = rcps.filter((r) => !isParticipantRole(r.role)).sort((a, b) => a.id.localeCompare(b.id));

  const cards: RecipientCard[] = [];
  for (const r of [...signers, ...ccs]) {
    const f = folds.get(r.id)!;
    // Reading order down the page: page, then top-to-bottom, then left-to-right.
    const mine = flds
      .filter((x) => x.recipientId === r.id)
      .sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
    const isSig = (t: string) => t === "signature" || t === "initials";
    cards.push({
      roleLabel: r.roleName ?? ROLE_LABELS[r.role as RecipientRole] ?? "Signer",
      name: r.name,
      email: r.email,
      ...(r.delegatedFrom ? { delegatedFrom: r.delegatedFrom } : {}),
      emailVerified: f.emailVerified,
      authentication: f.authMethod,
      ip: f.ip,
      userAgent: f.userAgent,
      fieldValues: mine
        .filter((x) => !isSig(x.type) && values.has(x.id))
        .map((x) => ({ label: x.label ?? x.type, value: values.get(x.id)! })),
      signatures: await Promise.all(
        mine
          .filter((x) => isSig(x.type) && x.signatureImageKey)
          .map(async (x) => ({
            label: x.label ?? x.type,
            png: await getObject(x.signatureImageKey!),
          })),
      ),
    });
  }

  return {
    documentId,
    title: doc.title,
    filename: doc.sourceFilename ?? doc.title,
    status: deriveStatus(doc),
    testMode: doc.testMode,
    outcomeReason,
    originalSha256: doc.sourceSha256,
    resultSha256: args.resultSha256,
    verifyUrl: `${env().BASE_URL}/verify/${args.vtoken}`,
    recipients: cards,
    events: log,
    generatedAt: new Date(),
  };
}

// Rendering (pdfmake)

// cwd is the product root in every runtime: next dev/start, the tsx worker,
// vitest, and the Docker image (WORKDIR /app carries the full source tree).
const FONT_DIR = join(process.cwd(), "assets", "fonts", "inter");
const INTER = {
  normal: join(FONT_DIR, "Inter-Regular.ttf"),
  bold: join(FONT_DIR, "Inter-SemiBold.ttf"),
};
pdfmake.setFonts({ Inter: INTER });
// The certificate embeds only data: URIs and the inlined lockup; the two font
// files are the only local reads pdfmake is ever allowed.
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy((p) => p === INTER.normal || p === INTER.bold);

// Read once at module load — the lockup is a shipped asset, not user input.
const LOCKUP = readFileSync(
  join(process.cwd(), "packages", "brand", "assets", "den", "corsac-lockup-on-light.svg"),
  "utf8",
);

// Verify-page palette (spec §12.8 contrast floor): ink on warm ground.
const INK = "#221f1a";
const BODY = "#3d372f";
const MUTED = "#777068";
const RULE = "#dcd7d0";
const GROUND = "#faf8f5";
const RED = "#96423a";
// Stamp fills. White on each clears the §12.8 floor by the same margin the
// verify page uses: 6.03:1 green, 6.97:1 amber, 6.69:1 red, 5.56:1 stone.
const GREEN = "#4c6b3f";
const AMBER = "#6e5620";
const STONE = "#6f675d";
const PAPER = "#ffffff";

const PAGE_W = 612;
const MARGIN = 54;
const CONTENT_W = PAGE_W - MARGIN * 2;

function fmt(d: Date): string {
  const date = d.toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
  });
  const time = d.toLocaleTimeString("en-US", {
    hour: "numeric", minute: "2-digit", timeZone: "UTC",
  });
  return `${date} at ${time} UTC`;
}

const rule = (margin: [number, number, number, number]): Content => ({
  canvas: [{ type: "line", x1: 0, y1: 0, x2: CONTENT_W, y2: 0, lineWidth: 0.5, lineColor: RULE }],
  margin,
});

/** Printed on every certificate, whatever its status; quoted verbatim on the /limitations page. */
export const SEAL_DISCLAIMER =
  "The seal on this document is cryptographic tamper evidence applied via Corsac Sign. " +
  "It is not an eIDAS advanced or qualified electronic signature or seal.";

function outcomeLine(data: CertificateData): string | null {
  if (data.status === "declined")
    return data.outcomeReason ? `DECLINED: ${data.outcomeReason}` : "DECLINED";
  if (data.status === "voided")
    return data.outcomeReason ? `VOIDED: ${data.outcomeReason}` : "VOIDED";
  if (data.status === "expired") return "EXPIRED"; // no reason clause — expiry has none
  return null; // completed and in-flight documents read from the event log
}

/**
 * The stamp struck on the masthead. Test mode outranks the lifecycle — a test
 * artifact is never certified, whatever state it reached — and no branch below
 * can promote a non-completed document to the green fill.
 */
type StampMark = "check" | "cross" | "bang" | "dot";

interface Stamp { label: string; fill: string; mark: StampMark }

function stampOf(data: CertificateData): Stamp {
  if (data.testMode) return { label: "TEST", fill: AMBER, mark: "bang" };
  switch (data.status) {
    case "declined": return { label: "DECLINED", fill: RED, mark: "cross" };
    case "voided": return { label: "VOIDED", fill: RED, mark: "cross" };
    case "expired": return { label: "EXPIRED", fill: RED, mark: "cross" };
    case "completed": return { label: "CERTIFIED", fill: GREEN, mark: "check" };
    default: return { label: "PENDING", fill: STONE, mark: "dot" };
  }
}

/** The mark inside the pill — never a tick on a document that was not certified. */
function stampCanvas(mark: StampMark): CanvasElement[] {
  const line = { type: "polyline" as const, lineWidth: 1.7, lineColor: PAPER, lineCap: "round" as const };
  if (mark === "check") {
    return [{ ...line, lineJoin: "round", points: [{ x: 0, y: 3.4 }, { x: 2.9, y: 6.3 }, { x: 8.2, y: 0.5 }] }];
  }
  if (mark === "cross") {
    return [
      { ...line, points: [{ x: 0.6, y: 0.6 }, { x: 7.2, y: 6.4 }] },
      { ...line, points: [{ x: 7.2, y: 0.6 }, { x: 0.6, y: 6.4 }] },
    ];
  }
  if (mark === "bang") {
    return [
      { ...line, points: [{ x: 3.9, y: 0.4 }, { x: 3.9, y: 4.3 }] },
      { type: "ellipse", x: 3.9, y: 6.4, r1: 0.95, r2: 0.95, color: PAPER },
    ];
  }
  return [{ type: "ellipse", x: 3.9, y: 3.5, r1: 3.1, r2: 3.1, lineWidth: 1.5, lineColor: PAPER }];
}

/**
 * A filled pill: the vector mark in the first cell, the word in the second,
 * both cells carrying the same fill so they read as one shape. The mark is
 * drawn rather than typed — Inter's glyph coverage is not a thing to bet the
 * masthead on.
 */
function stampBadge(stamp: Stamp): Column {
  const { label, fill } = stamp;
  return {
    width: "auto",
    table: {
      widths: ["auto", "auto"],
      body: [
        [
          {
            fillColor: fill,
            margin: [11, 3, 0, 0],
            canvas: stampCanvas(stamp.mark),
          },
          {
            text: label,
            fillColor: fill,
            color: PAPER,
            bold: true,
            fontSize: 8.5,
            characterSpacing: 1.1,
            margin: [6, 0, 12, 0],
          },
        ],
      ],
    },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: () => 0,
      paddingTop: () => 6,
      paddingBottom: () => 6,
      paddingLeft: () => 0,
      paddingRight: () => 0,
    },
  };
}

/** A field's printed heading: the small-caps label above its value. */
const fieldLabel = (label: string): Content => ({ text: label.toUpperCase(), style: "label" });

/** What each recorded auth method means, in the words the certificate prints. */
const AUTH_METHOD_LABELS: Record<string, string> = {
  email_link: "Email link",
  email_link_otp: "Email link and emailed one-time code",
  email_link_code: "Email link and access code shared by the sender",
  email_link_otp_code: "Email link, emailed one-time code and access code shared by the sender",
};

function partyBlock(r: RecipientCard): Content {
  const identity: Content[] = [
    { text: r.roleLabel, style: "role" },
    { text: r.name, bold: true, margin: [0, 1, 0, 0] },
    { text: r.email, margin: [0, 1, 0, 0] },
  ];

  const meta: string[] = [];
  if (r.delegatedFrom) meta.push(`Signing delegated by ${r.delegatedFrom}`);
  if (r.emailVerified !== null) {
    meta.push(`Email verification: ${r.emailVerified ? "Verified" : "Not verified"}`);
  }
  const method = r.authentication ? AUTH_METHOD_LABELS[r.authentication] : undefined;
  if (method) meta.push(`Authentication: ${method}`);
  if (r.ip) meta.push(`IP: ${r.ip}`);
  if (r.userAgent) meta.push(`User agent: ${r.userAgent}`);
  meta.forEach((line, i) => {
    identity.push({ text: line, color: BODY, margin: [0, i === 0 ? 8 : 0, 0, 0] });
  });

  const entries: Content[] = [
    ...r.fieldValues.map(
      (f): Content => ({ stack: [fieldLabel(f.label), { text: f.value }], margin: [0, 8, 0, 0] }),
    ),
    ...r.signatures.map(
      (s): Content => ({
        stack: [
          fieldLabel(s.label),
          {
            image: `data:image/png;base64,${s.png.toString("base64")}`,
            fit: [190, 52],
            margin: [0, 2, 0, 0],
          },
        ],
        margin: [0, 8, 0, 0],
      }),
    ),
  ];

  // Identity + the first entry travel together: a page break between "Party B"
  // and its values would strand the heading. Later entries stay individually
  // whole but flow freely, so a party with many fields never overflows the
  // page it starts on.
  return {
    stack: [
      { stack: [...identity, ...entries.slice(0, 1)], unbreakable: true },
      ...entries.slice(1).map((e): Content => ({ stack: [e], unbreakable: true })),
    ],
    margin: [0, 0, 0, 20],
  };
}

export async function renderCertificate(data: CertificateData): Promise<Buffer> {
  const content: Content[] = [];

  // Masthead: shipped lockup left at chrome scale, stamp opposite (brand.md §1
  // — the descriptor only ever appears via the asset, never as live text).
  const stamp = stampOf(data);
  content.push({
    columns: [
      { svg: LOCKUP, width: 104, margin: [0, 5, 0, 0] },
      { text: "", width: "*" },
      stampBadge(stamp),
    ],
  });

  content.push({
    columns: [
      { text: "Certificate of Completion", style: "docLabel", width: "*", margin: [0, 14, 0, 0] },
      {
        text: "Verify",
        link: data.verifyUrl,
        color: MUTED,
        decoration: "underline",
        alignment: "right",
        width: "auto",
        margin: [0, 19, 0, 0],
      },
    ],
  });

  content.push({ text: `Document ID: ${data.documentId}`, color: BODY, margin: [0, 3, 0, 0] });

  const outcome = outcomeLine(data);
  if (outcome) content.push({ text: outcome, bold: true, color: RED, margin: [0, 6, 0, 0] });
  if (data.testMode) {
    // §8 copy, never "not legally binding".
    content.push({
      text: "TEST MODE: not intended for execution",
      bold: true,
      color: RED,
      margin: [0, outcome ? 2 : 6, 0, 0],
    });
  }

  content.push(rule([0, 14, 0, 14]));

  // Document block: the title left (the file it was uploaded as beneath, when
  // that says something the title does not), hashes and generation time right.
  content.push({
    columns: [
      {
        width: "*",
        stack: [
          { text: data.title, bold: true },
          ...(data.filename !== data.title
            ? [{ text: `File: ${data.filename}`, color: BODY }]
            : []),
        ],
      },
      {
        width: 300,
        stack: [
          { text: "Original SHA-256:", bold: true },
          { text: data.originalSha256, style: "hash" },
          { text: "Result SHA-256:", bold: true, margin: [0, 4, 0, 0] },
          { text: data.resultSha256, style: "hash" },
          {
            text: [{ text: "Generated at: ", bold: true }, fmt(data.generatedAt)],
            margin: [0, 4, 0, 0],
          },
        ],
      },
    ],
  });

  content.push(rule([0, 14, 0, 14]));

  content.push({ text: "Parties", style: "h2", margin: [0, 0, 0, 10] });
  for (const r of data.recipients) content.push(partyBlock(r));

  // Event log: one row per chain event, in chain order.
  content.push({ text: "Event Log", style: "h2" });
  content.push({
    layout: {
      // Hairline between rows, none at the outer edges — the log reads as a
      // list, not a boxed table.
      hLineWidth: (i: number, node: { table: { body: unknown[] } }) =>
        i === 0 || i === node.table.body.length ? 0 : 0.5,
      hLineColor: () => RULE,
      vLineWidth: () => 0,
      paddingTop: () => 5,
      paddingBottom: () => 5,
      paddingLeft: () => 0,
      paddingRight: () => 0,
    },
    table: {
      widths: [170, "*"],
      body: data.events.map((e) => [
        { text: fmt(e.at), color: BODY },
        { text: e.text },
      ]),
    },
  });

  // README "Status" and /limitations both promise this on every certificate.
  content.push(rule([0, 14, 0, 10]));
  content.push({ text: SEAL_DISCLAIMER, color: BODY, fontSize: 8 });

  const dd: TDocumentDefinitions = {
    pageSize: "LETTER",
    pageMargins: [MARGIN, MARGIN, MARGIN, MARGIN],
    info: { title: `Certificate of completion: ${data.title}` },
    // Warm bands top and bottom — the verify page's ground, so the printed
    // artifact and the web view read as the same surface.
    background: (_page, size) => [
      {
        canvas: [
          { type: "rect", x: 0, y: 0, w: size.width, h: 18, color: GROUND },
          { type: "rect", x: 0, y: size.height - 18, w: size.width, h: 18, color: GROUND },
        ],
      },
    ],
    footer: (page, pages) => ({
      text: `Page ${page} of ${pages}`,
      alignment: "right",
      fontSize: 7.5,
      color: MUTED,
      margin: [MARGIN, 10, MARGIN, 0],
    }),
    defaultStyle: { font: "Inter", fontSize: 9, color: INK, lineHeight: 1.35 },
    styles: {
      docLabel: { fontSize: 17, color: INK, characterSpacing: 0.2 },
      h2: { fontSize: 11.5, bold: true, margin: [0, 12, 0, 6] },
      role: { fontSize: 8, bold: true, color: MUTED, characterSpacing: 0.5 },
      label: { fontSize: 6.5, color: MUTED, characterSpacing: 0.4 },
      hash: { fontSize: 8, color: BODY },
    },
    content,
  };
  return pdfmake.createPdf(dd).getBuffer();
}
