import { and, asc, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { decideAccess } from "@/lib/access/feed";
import { isRefused, type Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { enrolments, outreachDomains, outreachMailboxDays, outreachMailboxes, outreachTokens, users, type OutreachMailboxProvider, type OutreachMailboxState, type OutreachPausedReason } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { managerIds } from "@/lib/notifications/tell";
import { inboxConn, inbox } from "@/lib/notifications/service";
import { madeByTool, mustAsk, type Via } from "@/lib/outward/hold";
import { lowerToday, peekDay, rampSettings } from "./allowance";
import { MAILBOX_REFUSE, OAUTH_REFUSE, PAUSED_WORDS, removedMailboxWords, SMTP_REFUSE } from "./mail-words";
import { practiceOutreachAllowed } from "./mail/practice";
import type { MailboxProvider } from "./mail/provider";
import { providerFor } from "./mail/providers";
import { revokeDroppedGrant } from "./mail/tokens";
import { ceilingOf, rampWords, utcDay } from "./ramp";
import { openOutreachSecret, sealOutreachSecret } from "./mail/box";
import { startMailboxSync } from "./engine/sync";

/**
 * Outreach mailboxes (DESIGN 6.1, 8.1.2 to 8.1.4): a member's own mailbox on an outreach domain that passes its checks,
 * which the mail comes from (the From name, the signature, the replies). Connecting one is a person's, on screen (a
 * Google or Microsoft consent is a browser's, another service's password never passes through a tool). Pausing is
 * anyone's and never held; resuming is a manager's, on its page while the hold is on; a tool may lower a ceiling, never
 * raise one. A mailbox pauses itself on a block, bounces, a failing domain or a connection it cannot keep, and each
 * self-pause puts its ramp back a week.
 */

export interface MailboxView {
  id: string;
  address: string;
  domainId: string;
  domain: string;
  ownerId: string;
  ownerName: string | null;
  provider: OutreachMailboxProvider;
  state: OutreachMailboxState;
  pausedReason: OutreachPausedReason | null;
  pausedAt: Date | null;
  /** Why it is paused, in its page's words. */
  pausedWords: string | null;
  signature: string;
  /** Its own ceiling, or null for the workspace's. */
  ceiling: number | null;
  /** The ceiling that applies. */
  ceilingNow: number;
  rampStartedOn: string | null;
  rampWeeksBack: number;
  /** "Week 2: 15 a day, rising by 5 a week to 40". */
  rampWords: string;
  today: { cap: number; sent: number; left: number; conversation: number };
  syncedAt: Date | null;
  syncError: string | null;
  createdAt: Date;
}

const baseSelect = {
  id: outreachMailboxes.id,
  address: outreachMailboxes.address,
  domainId: outreachMailboxes.domainId,
  domain: outreachDomains.domain,
  ownerId: outreachMailboxes.ownerId,
  ownerName: users.name,
  provider: outreachMailboxes.provider,
  state: outreachMailboxes.state,
  pausedReason: outreachMailboxes.pausedReason,
  pausedAt: outreachMailboxes.pausedAt,
  signature: outreachMailboxes.signature,
  ceiling: outreachMailboxes.ceiling,
  rampStartedOn: outreachMailboxes.rampStartedOn,
  rampWeeksBack: outreachMailboxes.rampWeeksBack,
  syncedAt: outreachMailboxes.syncedAt,
  syncError: outreachMailboxes.syncError,
  createdAt: outreachMailboxes.createdAt,
};

async function views(dbx: DbOrTx, where: ReturnType<typeof and>, now: Date): Promise<MailboxView[]> {
  const rows = await dbx
    .select(baseSelect)
    .from(outreachMailboxes)
    .innerJoin(outreachDomains, eq(outreachDomains.id, outreachMailboxes.domainId))
    .innerJoin(users, eq(users.id, outreachMailboxes.ownerId))
    .where(where)
    .orderBy(asc(outreachMailboxes.address));
  const settings = await rampSettings(dbx);
  const day = utcDay(now);
  return Promise.all(
    rows.map(async (r) => {
      const ramp = { ceiling: r.ceiling, startedOn: r.rampStartedOn, weeksBack: r.rampWeeksBack };
      const today = await peekDay(dbx, r.id, now);
      return {
        ...r,
        pausedWords: r.state === "paused" && r.pausedReason ? (PAUSED_WORDS[r.pausedReason] ?? null) : null,
        ceilingNow: ceilingOf(settings, ramp),
        rampWords: rampWords(settings, ramp, day),
        today: { cap: today.cap, sent: today.sent, left: today.left, conversation: today.conversation },
      };
    }),
  );
}

/** Every mailbox not removed, by address. */
export const listOutreachMailboxes = (dbx: DbOrTx, now: Date = new Date()): Promise<MailboxView[]> => views(dbx, and(isNull(outreachMailboxes.removedAt)), now);

export async function outreachMailboxOf(dbx: DbOrTx, id: string, now: Date = new Date()): Promise<MailboxView | null> {
  const [row] = await views(dbx, and(eq(outreachMailboxes.id, id), isNull(outreachMailboxes.removedAt)), now);
  return row ?? null;
}

/** The mailbox's days, newest first, for its page's chart and its health (30 days by default). */
export async function mailboxDays(dbx: DbOrTx, id: string, days = 30, now: Date = new Date()) {
  const since = utcDay(new Date(now.getTime() - (days - 1) * 86_400_000));
  return dbx
    .select()
    .from(outreachMailboxDays)
    .where(and(eq(outreachMailboxDays.mailboxId, id), gte(outreachMailboxDays.day, since)))
    .orderBy(desc(outreachMailboxDays.day));
}

/** The member a mailbox belongs to, and whether `by` may change it (its owner, or a manager). */
const ownerOrManager = (by: User, ownerId: string) => by.id === ownerId || canManage(by);

/** The mailbox row for a change, locked, or the refusal. */
async function liveRow(tx: DbOrTx, id: string) {
  const [row] = await tx.select().from(outreachMailboxes).where(eq(outreachMailboxes.id, id)).for("update").limit(1);
  if (!row || row.removedAt) return null;
  return row;
}

export interface ConnectInput {
  address: unknown;
  /** The member the mail comes from: the caller unless a manager names another member. */
  ownerId?: unknown;
  provider: OutreachMailboxProvider;
  signature?: unknown;
}

/** The address cleaned, and its live domain, or the refusal. */
export async function mailboxAddress(dbx: DbOrTx, raw: unknown): Promise<Refused | { address: string; domainId: string; domain: string }> {
  const address = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const at = address.lastIndexOf("@");
  if (at < 1 || at === address.length - 1 || address.length > 254 || /\s/.test(address)) return { error: MAILBOX_REFUSE.address };
  const domain = address.slice(at + 1);
  const [row] = await dbx
    .select({ id: outreachDomains.id, domain: outreachDomains.domain, status: outreachDomains.status })
    .from(outreachDomains)
    .where(and(eq(outreachDomains.domain, domain), isNull(outreachDomains.removedAt)))
    .limit(1);
  if (!row || row.status !== "passing") return { error: MAILBOX_REFUSE.domainNotPassing };
  return { address, domainId: row.id, domain: row.domain };
}

/** Who owns a mailbox being connected: the caller, or a member a manager names. */
export async function mailboxOwner(dbx: DbOrTx, by: User, raw: unknown): Promise<Refused | string> {
  const named = typeof raw === "string" && raw.trim() ? raw.trim() : by.id;
  if (named === by.id) return by.kind === "person" ? by.id : { error: MAILBOX_REFUSE.ownerNotMember };
  if (!canManage(by)) return { error: MAILBOX_REFUSE.ownOnly };
  const [owner] = await dbx.select({ id: users.id, kind: users.kind }).from(users).where(eq(users.id, named)).limit(1);
  // A person who no longer has Growth (their access ended in Admin) owns no new mailbox.
  if (!owner || owner.kind !== "person" || !(await decideAccess(owner.id)).allow) return { error: MAILBOX_REFUSE.ownerNotMember };
  return owner.id;
}

const cleanSignature = (raw: unknown): string | Refused => {
  const text = typeof raw === "string" ? raw.replace(/\r\n?/g, "\n").trim() : "";
  return text.length > 600 ? { error: MAILBOX_REFUSE.signature } : text;
};

/**
 * Keep a mailbox whose sign-in was proved (its provider's `verify`, and for another mail service a message to the
 * member's own address, `./mail/smtp.ts`), active at once. The provider kinds each prove their own way before calling
 * this: nothing is kept before that. `secretBox` is another service's sealed connection, made with `id` as its data.
 */
export async function keepConnectedMailbox(
  db: Db,
  by: User,
  input: { id: string; address: string; domainId: string; ownerId: string; provider: OutreachMailboxProvider; signature: string; secretBox?: string | null },
  /** What else is kept with the mailbox, in its transaction (a Google or Microsoft mailbox's token row). */
  alsoIn?: (tx: DbOrTx) => Promise<void>,
): Promise<Refused | MailboxView> {
  try {
    await db.transaction(async (tx) => {
      await tx.insert(outreachMailboxes).values({
        id: input.id,
        domainId: input.domainId,
        address: input.address,
        ownerId: input.ownerId,
        provider: input.provider,
        secretBox: input.secretBox ?? null,
        signature: input.signature,
        state: "active",
        createdBy: by.id,
      });
      if (alsoIn) await alsoIn(tx);
      await startMailboxSync(tx, input.id);
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.mailbox_connected", targetType: "outreach_mailbox", targetId: input.id, meta: { provider: input.provider } });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: MAILBOX_REFUSE.taken(input.address) };
    throw err;
  }
  return (await outreachMailboxOf(db, input.id))!;
}

/** What connecting a mailbox on another mail service takes (DESIGN 6.1): hosts, security and a password. */
export interface SmtpConnectInput {
  address: unknown;
  ownerId?: unknown;
  signature?: unknown;
  smtpHost: unknown;
  smtpPort: unknown;
  imapHost: unknown;
  imapPort: unknown;
  security: unknown;
  user: unknown;
  password: unknown;
}

const HOST_FORM = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const port = (raw: unknown): number | null => {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 65_535 ? n : null;
};

/** The connection inputs read and checked, or the refusal (plain security refused before any connection is made). */
function readConnection(input: Pick<SmtpConnectInput, "smtpHost" | "smtpPort" | "imapHost" | "imapPort" | "security" | "user">): Refused | { smtpHost: string; smtpPort: number; imapHost: string; imapPort: number; security: "tls" | "starttls"; user: string } {
  const smtpHost = typeof input.smtpHost === "string" ? input.smtpHost.trim().toLowerCase() : "";
  const imapHost = typeof input.imapHost === "string" ? input.imapHost.trim().toLowerCase() : "";
  if (!smtpHost || !HOST_FORM.test(smtpHost)) return { error: SMTP_REFUSE.smtpHost };
  if (!imapHost || !HOST_FORM.test(imapHost)) return { error: SMTP_REFUSE.imapHost };
  const smtpPort = port(input.smtpPort);
  const imapPort = port(input.imapPort);
  if (smtpPort === null || imapPort === null) return { error: SMTP_REFUSE.ports };
  const security = input.security === "tls" || input.security === "starttls" ? input.security : null;
  if (security === null) return { error: SMTP_REFUSE.security };
  const user = typeof input.user === "string" ? input.user.trim() : "";
  if (!user || user.length > 254) return { error: SMTP_REFUSE.user };
  return { smtpHost, smtpPort, imapHost, imapPort, security, user };
}

/** The note a mailbox sends to its owner's own address when it is connected: the proof the connection works both ways. */
export function connectedNote(from: string, to: string): string {
  return [
    `From: ${from}`,
    `To: ${to}`,
    "Subject: Connected for outreach",
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    `This mailbox is now connected for outreach. This message went through your mail service to prove it: it sent, and it can read what comes back.`,
    "",
  ].join("\r\n");
}

/**
 * Connect a mailbox on another mail service (DESIGN 6.1): the address must be on an outreach domain that passes its
 * checks, the connection is proved before anything is kept (a login to both its SMTP and IMAP services, then a message
 * to the member's own address), and the password is sealed to the row. A person's, on screen only: no tool carries a
 * password (the parity map's `human` exemption).
 */
export async function connectSmtpMailbox(db: Db, by: User, input: SmtpConnectInput, via: Via): Promise<Refused | MailboxView> {
  if (via !== "screen" || by.kind !== "person") return { error: MAILBOX_REFUSE.provider };
  const read = readConnection(input);
  if ("error" in read) return read;
  const password = typeof input.password === "string" ? input.password : "";
  if (!password) return { error: SMTP_REFUSE.password };
  const where = await mailboxAddress(db, input.address);
  if ("error" in where) return where;
  const ownerId = await mailboxOwner(db, by, input.ownerId);
  if (typeof ownerId !== "string") return ownerId;
  const signature = cleanSignature(input.signature);
  if (typeof signature !== "string") return signature;
  const [owner] = await db.select({ email: users.email }).from(users).where(eq(users.id, ownerId)).limit(1);
  if (!owner?.email) return { error: MAILBOX_REFUSE.ownerNotMember };
  const id = newId("obx");
  const secretBox = sealOutreachSecret(id, { smtp_host: read.smtpHost, smtp_port: read.smtpPort, imap_host: read.imapHost, imap_port: read.imapPort, security: read.security, user: read.user, password });
  const provider = providerFor({ id, address: where.address, provider: "smtp", secretBox })!;
  try {
    await provider.verify();
    await provider.send(connectedNote(where.address, owner.email), { messageId: `<${id}.${Date.now()}@${where.domain}>` });
  } catch (err) {
    return { error: MAILBOX_REFUSE.signIn(err instanceof Error ? err.message : String(err)) };
  }
  return keepConnectedMailbox(db, by, { id, ...where, ownerId, provider: "smtp", signature, secretBox });
}

/**
 * Change a mailbox's connection (its hosts, its security, its user), proving the new one as connecting does: a login to
 * both and a message to the owner's own address. A blank password keeps the old one. Its owner or a person who can
 * manage, on screen only.
 */
export async function changeSmtpMailboxConnection(db: Db, by: User, id: string, input: Omit<SmtpConnectInput, "address" | "ownerId" | "signature">, via: Via): Promise<Refused | MailboxView> {
  if (via !== "screen" || by.kind !== "person") return { error: MAILBOX_REFUSE.provider };
  const read = readConnection(input);
  if ("error" in read) return read;
  const [row] = await db.select().from(outreachMailboxes).where(and(eq(outreachMailboxes.id, id), isNull(outreachMailboxes.removedAt))).limit(1);
  if (!row || row.provider !== "smtp") return { error: MAILBOX_REFUSE.notFound };
  if (!ownerOrManager(by, row.ownerId)) return { error: MAILBOX_REFUSE.ownerOrManager };
  const old = row.secretBox ? openOutreachSecret(id, row.secretBox) : null;
  // A blank password keeps the sealed one only for the same servers and sign-in: the sealed password never goes to a
  // host, a port, a security or a user it was not given for.
  const sameTarget =
    old !== null &&
    old.smtp_host.toLowerCase() === read.smtpHost.toLowerCase() &&
    old.smtp_port === read.smtpPort &&
    old.imap_host.toLowerCase() === read.imapHost.toLowerCase() &&
    old.imap_port === read.imapPort &&
    old.security === read.security &&
    old.user === read.user;
  const typed = typeof input.password === "string" && input.password !== "" ? input.password : null;
  if (!typed && old && !sameTarget) return { error: SMTP_REFUSE.passwordAgain };
  const password = typed ?? old?.password;
  if (!password) return { error: SMTP_REFUSE.password };
  const [owner] = await db.select({ email: users.email }).from(users).where(eq(users.id, row.ownerId)).limit(1);
  if (!owner?.email) return { error: MAILBOX_REFUSE.ownerNotMember };
  const secretBox = sealOutreachSecret(id, { smtp_host: read.smtpHost, smtp_port: read.smtpPort, imap_host: read.imapHost, imap_port: read.imapPort, security: read.security, user: read.user, password });
  const provider = providerFor({ id, address: row.address, provider: "smtp", secretBox })!;
  try {
    await provider.verify();
    await provider.send(connectedNote(row.address, owner.email), { messageId: `<${id}.${Date.now()}@${row.address.slice(row.address.lastIndexOf("@") + 1)}>` });
  } catch (err) {
    return { error: MAILBOX_REFUSE.signIn(err instanceof Error ? err.message : String(err)) };
  }
  await db.transaction(async (tx) => {
    await tx.update(outreachMailboxes).set({ secretBox }).where(eq(outreachMailboxes.id, id));
    // A connection proved again restarts its read, as the sign-in's reconnect does (LR-L4): a pause for its connection
    // is lifted, its failed reads are forgotten, and any other pause keeps its reason (a manager resumes that).
    if (row.state === "paused" && row.pausedReason === "connection") {
      await tx.update(outreachMailboxes).set({ state: "active", pausedReason: null, pausedAt: null, pausedBy: null, syncFailures: 0, syncError: null }).where(eq(outreachMailboxes.id, id));
      await startMailboxSync(tx, id);
    } else if (row.syncFailures > 0) {
      await tx.update(outreachMailboxes).set({ syncFailures: 0, syncError: null }).where(eq(outreachMailboxes.id, id));
      await startMailboxSync(tx, id);
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.mailbox_changed", targetType: "outreach_mailbox", targetId: id, meta: { via, what: "connection" } });
  });
  return (await outreachMailboxOf(db, id))!;
}

/** The door to a mailbox's provider, or null for a kind with none here. */
export function mailboxProvider(row: { id: string; address: string; provider: OutreachMailboxProvider; secretBox?: string | null }): MailboxProvider | null {
  return providerFor({ id: row.id, address: row.address, provider: row.provider, secretBox: row.secretBox });
}

/** Pause a mailbox, as a person or a tool asks: anyone, never held. Pausing one paused already changes nothing. */
export async function pauseMailbox(db: Db, by: User, id: string, note?: string | null): Promise<Refused | MailboxView> {
  const done = await db.transaction(async (tx) => {
    const row = await liveRow(tx, id);
    if (!row) return { error: MAILBOX_REFUSE.notFound } satisfies Refused;
    if (row.state !== "active" && row.state !== "connecting") return { changed: false };
    await tx.update(outreachMailboxes).set({ state: "paused", pausedReason: "person", pausedAt: new Date(), pausedBy: by.id }).where(eq(outreachMailboxes.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.mailbox_paused", targetType: "outreach_mailbox", targetId: id, meta: { reason: "person", noted: Boolean(note?.trim()) } });
    return { changed: true };
  });
  if (isRefused(done)) return done;
  return (await outreachMailboxOf(db, id))!;
}

/**
 * A mailbox pausing itself (DESIGN 8.1.4), in the caller's transaction: every active mailbox the selector names goes to
 * `paused` with the reason, its ramp put back a week (not for `owner_left`), and its owner and the managers hear it (bell `trouble`). Answers
 * how many paused.
 */
export async function pauseMailboxesFor(tx: DbOrTx, which: { domainId: string } | { mailboxId: string }, reason: Exclude<OutreachPausedReason, "person">, now: Date = new Date()): Promise<number> {
  const where = "domainId" in which ? eq(outreachMailboxes.domainId, which.domainId) : eq(outreachMailboxes.id, which.mailboxId);
  const paused = await tx
    .update(outreachMailboxes)
    // An owner who left is no fault of the mailbox's: its ramp stays where it was for whoever has it next (LR-N1).
    .set({ state: "paused", pausedReason: reason, pausedAt: now, pausedBy: null, ...(reason === "owner_left" ? {} : { rampWeeksBack: sql`${outreachMailboxes.rampWeeksBack} + 1` }) })
    .where(and(where, eq(outreachMailboxes.state, "active"), isNull(outreachMailboxes.removedAt)))
    .returning({ id: outreachMailboxes.id, address: outreachMailboxes.address, ownerId: outreachMailboxes.ownerId });
  const managers = paused.length ? await managerIds(tx) : [];
  for (const m of paused) {
    await writeAudit(tx, { actor: { type: "system" }, action: "outreach.mailbox_paused", targetType: "outreach_mailbox", targetId: m.id, meta: { reason } });
    const to = [...new Set([m.ownerId, ...managers])];
    await inbox.notify(inboxConn(tx), {
      to,
      topic: "trouble",
      tone: "warning",
      title: `${m.address} paused itself`,
      body: PAUSED_WORDS[reason] ?? null,
      href: `/settings/outreach/mailboxes/${m.id}`,
      groupKey: `outreach.mailbox:${m.id}`,
    });
  }
  return paused.length;
}

/** Resume a paused mailbox: a manager, on its page while the hold is on (a tool's resume is refused then). */
export async function resumeMailbox(db: Db, by: User, id: string, via: Via): Promise<Refused | MailboxView> {
  if (await mustAsk(db, by, via)) return { error: MAILBOX_REFUSE.resumeByTool };
  if (!canManage(by)) return { error: `Only a person who can manage resumes a mailbox.` };
  const done = await db.transaction(async (tx) => {
    const row = await liveRow(tx, id);
    if (!row) return { error: MAILBOX_REFUSE.notFound } satisfies Refused;
    if (row.state === "disconnected") return { error: MAILBOX_REFUSE.cannotResume } satisfies Refused;
    if (row.state !== "paused") return { error: MAILBOX_REFUSE.notPaused } satisfies Refused;
    if (row.provider === "google" || row.provider === "microsoft") {
      const [token] = await tx.select({ revokedAt: outreachTokens.revokedAt }).from(outreachTokens).where(eq(outreachTokens.mailboxId, id)).limit(1);
      if (!token || token.revokedAt) return { error: OAUTH_REFUSE.reconnect } satisfies Refused;
    }
    await tx
      .update(outreachMailboxes)
      .set({ state: "active", pausedReason: null, pausedAt: null, pausedBy: null, syncFailures: 0, syncError: null })
      .where(eq(outreachMailboxes.id, id));
    // A mailbox paused for its connection stopped being read: reading starts again with it.
    await startMailboxSync(tx, id);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.mailbox_resumed", targetType: "outreach_mailbox", targetId: id, meta: { was: row.pausedReason ?? "person" } });
    return { ok: true };
  });
  if (isRefused(done)) return done;
  return (await outreachMailboxOf(db, id))!;
}

/**
 * Change a mailbox's signature (its owner or a manager) or its own ceiling (a manager). Through a tool a ceiling may
 * only come down: "Raise a limit on the mailbox's page." A blank ceiling is the workspace's.
 */
export async function setMailboxLimits(db: Db, by: User, id: string, input: { signature?: unknown; ceiling?: unknown }, via: Via): Promise<Refused | MailboxView> {
  const settings = await rampSettings(db);
  const done = await db.transaction(async (tx) => {
    const row = await liveRow(tx, id);
    if (!row) return { error: MAILBOX_REFUSE.notFound } satisfies Refused;
    if (!ownerOrManager(by, row.ownerId)) return { error: MAILBOX_REFUSE.ownerOrManager } satisfies Refused;
    const set: Partial<typeof outreachMailboxes.$inferInsert> = {};
    let lowered: number | null = null;
    if (input.signature !== undefined) {
      const signature = cleanSignature(input.signature);
      if (typeof signature !== "string") return signature;
      if (signature !== row.signature) set.signature = signature;
    }
    if (input.ceiling !== undefined) {
      if (!canManage(by)) return { error: MAILBOX_REFUSE.ownerOrManager } satisfies Refused;
      const raw = input.ceiling;
      const ceiling = raw === null || raw === "" ? null : Number(raw);
      if (ceiling !== null && (!Number.isInteger(ceiling) || ceiling < 1 || ceiling > 100)) return { error: MAILBOX_REFUSE.ceiling } satisfies Refused;
      const was = ceilingOf(settings, row);
      const will = ceilingOf(settings, { ceiling });
      // Raising a limit is never a tool's, whatever the hold says (DESIGN 9): a person on the mailbox's page.
      if (will > was && madeByTool(by, via)) return { error: MAILBOX_REFUSE.raiseByTool } satisfies Refused;
      if (ceiling !== row.ceiling) set.ceiling = ceiling;
      if (will < was) lowered = will;
    }
    if (Object.keys(set).length === 0) return { ok: true };
    await tx.update(outreachMailboxes).set(set).where(eq(outreachMailboxes.id, id));
    if (lowered !== null) await lowerToday(tx, { mailboxId: id }, lowered);
    if (set.ceiling !== undefined) {
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.limits_changed", targetType: "outreach_mailbox", targetId: id, meta: { ceiling: set.ceiling ?? null, via } });
    }
    if (set.signature !== undefined) {
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.mailbox_changed", targetType: "outreach_mailbox", targetId: id, meta: { via } });
    }
    return { ok: true };
  });
  if ("error" in done) return done;
  return (await outreachMailboxOf(db, id))!;
}

/**
 * Remove a mailbox, for a person who can manage Growth: it sends and reads nothing more, its tokens and password go, and
 * its people's next email steps wait for a person to choose another mailbox or stop them (the answer says how many).
 */
export async function removeMailbox(db: Db, by: User, id: string): Promise<Refused | { id: string; removed: boolean; waiting: number; words: string }> {
  if (!canManage(by)) return { error: `Only a person who can manage removes a mailbox.` };
  let dropped: { provider: "google" | "microsoft"; sealed: string } | undefined;
  const done = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(outreachMailboxes).where(eq(outreachMailboxes.id, id)).for("update").limit(1);
    if (!row) return { error: MAILBOX_REFUSE.notFound };
    if (row.removedAt) return { id, removed: false, waiting: 0, words: MAILBOX_REFUSE.removed };
    await tx.update(outreachMailboxes).set({ state: "removed", removedAt: new Date(), secretBox: null }).where(eq(outreachMailboxes.id, id));
    [dropped] = await tx.delete(outreachTokens).where(eq(outreachTokens.mailboxId, id)).returning({ provider: outreachTokens.provider, sealed: outreachTokens.sealed });
    const [{ n }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(enrolments)
      .where(and(eq(enrolments.mailboxId, id), inArray(enrolments.state, ["active", "paused", "waiting"])));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.mailbox_removed", targetType: "outreach_mailbox", targetId: id, meta: { waiting: n } });
    const [owner] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, row.ownerId)).limit(1);
    return { id, removed: true, waiting: n, words: removedMailboxWords(owner?.name?.split(" ")[0] || owner?.email || row.address, n) };
  });
  // A grant that is this app's alone is ended at Google too, once the row is gone (best effort: the removal never waits on Google).
  if (dropped) await revokeDroppedGrant(id, dropped);
  return done;
}

/** The managers and the mailbox's owner, told something about a mailbox (a connection that failed, say). */
export async function tellAboutMailbox(tx: DbOrTx, mailbox: { id: string; address: string; ownerId: string }, title: string, body: string): Promise<void> {
  const to = [...new Set([mailbox.ownerId, ...(await managerIds(tx))])];
  await inbox.notify(inboxConn(tx), { to, topic: "trouble", tone: "warning", title, body, href: `/settings/outreach/mailboxes/${mailbox.id}`, groupKey: `outreach.mailbox:${mailbox.id}` });
}

