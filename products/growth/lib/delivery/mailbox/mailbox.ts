import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { isEmail, normalizeEmail } from "@/lib/audience/email";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import type { Db, DbOrTx } from "@/lib/db/client";
import { bounceMailboxes, bounceReports, mailServices, type BounceMailbox, type MailboxAfterRead, type MailboxSecurity } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { tellManagers } from "@/lib/notifications/tell";
import { openMailboxPassword, sealMailboxPassword } from "../box";
import { serviceManageRefusal, serviceUseRefusal } from "../services";
import { MAIL_FAILURE_WORDS, MailHostBlockedError, mailPort, vetMailHost } from "../hosts";
import { mailboxPort } from "./imapflow";
import { MailboxError, type MailboxConnection, type MailboxPort } from "./port";
import { practiceMailboxAllowed, practiceMailboxPort } from "./practice";

/**
 * Setting it up or changing it is a person's on the screen alone (it carries a password). Growth signs in and opens
 * the folder before it saves anything.
 */

export const MOVE_TO = `${HEAD.name} reports`;

export const MAILBOX_REFUSE = {
  address: "Give the bounce address, such as bounces@your-domain.com.",
  host: "Give the mailbox's IMAP server, such as imap.your-domain.com.",
  port: "Give an IMAP port: 993 for TLS, 143 for STARTTLS.",
  security: "Choose TLS or STARTTLS. Plain IMAP is refused: the password would cross the network in clear.",
  user: "Give the user name the mailbox signs in with.",
  password: "Give the mailbox's password (an app password for Google Workspace).",
  folder: "Give the folder to read, such as INBOX.",
  moveTo: "Give the folder read reports move to.",
  afterRead: "Choose what happens to a report once it is read: move it, mark it as read, or delete it.",
  practice: "This server has no test mailbox, so a practice mailbox cannot be set up here.",
  none: "There is no bounce mailbox.",
} as const;

/** The live bounce mailbox, or null. */
export async function getMailbox(dbx: DbOrTx): Promise<BounceMailbox | null> {
  const [row] = await dbx.select().from(bounceMailboxes).where(isNull(bounceMailboxes.removedAt)).limit(1);
  return row ?? null;
}

export const portFor = (row: Pick<BounceMailbox, "practice">): MailboxPort => (row.practice ? practiceMailboxPort : guarded(realPortForTests ?? mailboxPort));

/**
 * Every connect resolves the host now, refuses a non-public answer before any socket opens, and dials the vetted
 * address.
 */
const guarded = (port: MailboxPort): MailboxPort => ({
  async connect(conn) {
    return port.connect({ ...conn, address: await vetMailHost(conn.host) });
  },
});

/** For tests only. */
let realPortForTests: MailboxPort | null = null;
export function setMailboxPortForTests(port: MailboxPort | null): void {
  realPortForTests = port;
}

export interface MailboxInput {
  address?: unknown;
  host?: unknown;
  port?: unknown;
  security?: unknown;
  username?: unknown;
  /** Blank on a change keeps the one there is. */
  password?: unknown;
  folder?: unknown;
  afterRead?: unknown;
  moveTo?: unknown;
  practice?: unknown;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function tryMailbox(port: MailboxPort, conn: MailboxConnection, folder: string): Promise<{ ok: true; exists: number; uidValidity: number; uidNext: number } | { ok: false; words: string }> {
  try {
    const session = await port.connect(conn);
    try {
      const f = await session.open(folder);
      return { ok: true, ...f };
    } finally {
      await session.close().catch(() => {});
    }
  } catch (err) {
    return { ok: false, words: failureWords(conn.host, err) };
  }
}

/** One fixed sentence per kind, never what the server said. */
export function failureWords(host: string, err: unknown): string {
  if (err instanceof MailHostBlockedError) return MAIL_FAILURE_WORDS.blocked(host);
  if (err instanceof MailboxError) {
    if (err.failure === "folder") return err.message;
    if (err.failure === "login") return MAIL_FAILURE_WORDS.login(host);
    if (err.failure === "tls") return MAIL_FAILURE_WORDS.certificate(host);
    if (err.failure === "protocol") return MAIL_FAILURE_WORDS.protocol(host);
  }
  return MAIL_FAILURE_WORDS.connect(host);
}

export async function setMailbox(db: Db, by: User, input: MailboxInput, now: Date = new Date()): Promise<Refused | { id: string; words: string }> {
  const refused = serviceManageRefusal(by);
  if (refused) return { error: refused };
  const live = await getMailbox(db);
  const address = text(input.address, 320);
  if (!isEmail(address)) return { error: MAILBOX_REFUSE.address };
  const host = text(input.host, 255).toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) return { error: MAILBOX_REFUSE.host };
  const security = text(input.security, 20) as MailboxSecurity;
  if (security !== "tls" && security !== "starttls") return { error: MAILBOX_REFUSE.security };
  const port = Number(text(input.port, 6) || (security === "tls" ? 993 : 143));
  if (!Number.isInteger(port) || !mailPort("imap", port)) return { error: MAILBOX_REFUSE.port };
  const username = text(input.username, 320);
  if (!username) return { error: MAILBOX_REFUSE.user };
  const practice = input.practice === true || input.practice === "on" || input.practice === "true";
  if (practice && !practiceMailboxAllowed()) return { error: MAILBOX_REFUSE.practice };
  const given = typeof input.password === "string" ? input.password.slice(0, 512) : "";
  // A practice mailbox signs in to nothing.
  const password = given || (live ? openMailboxPassword(live.id, live.secretBox) : null) || (practice ? "practice" : "");
  if (!password) return { error: MAILBOX_REFUSE.password };
  const folder = text(input.folder, 200) || "INBOX";
  const afterRead = (text(input.afterRead, 10) || "move") as MailboxAfterRead;
  if (!["move", "seen", "delete"].includes(afterRead)) return { error: MAILBOX_REFUSE.afterRead };
  const moveTo = text(input.moveTo, 200) || MOVE_TO;

  const tried = await tryMailbox(portFor({ practice }), { host, port, security, username, password }, folder);
  if (!tried.ok) return { error: tried.words };
  const words = `Signed in and opened ${folder}: ${tried.exists === 1 ? "1 message" : `${tried.exists} messages`} there now. Reading starts with what comes next.`;
  const id = live?.id ?? newId("mbx");
  // Reading starts at the folder's end: what is there already is a person's, not a report this server is waiting for.
  const cursor = { uidValidity: tried.uidValidity, lastUid: Math.max(0, tried.uidNext - 1) };
  const sameFolder = live && live.host === host && live.username === username && live.folder === folder;
  await db.transaction(async (tx) => {
    const values = { address: normalizeEmail(address), host, port, security, username, secretBox: sealMailboxPassword(id, password), folder, afterRead, moveTo, practice, state: "reading" as const, stateWords: words, checkedAt: now, updatedAt: now, ...(sameFolder ? {} : cursor) };
    if (live) await tx.update(bounceMailboxes).set(values).where(eq(bounceMailboxes.id, id));
    else await tx.insert(bounceMailboxes).values({ id, ...values, ...cursor, createdBy: by.id });
    // Services whose reports come to it send with its address as their return path.
    for (const s of await tx.select({ id: mailServices.id, settings: mailServices.reportsSettings }).from(mailServices).where(and(eq(mailServices.reports, "mailbox"), isNull(mailServices.archivedAt))))
      await tx.update(mailServices).set({ reportsSettings: { ...s.settings, mailbox_address: normalizeEmail(address) }, updatedAt: now }).where(eq(mailServices.id, s.id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: live ? "mail.bounce_mailbox_changed" : "mail.bounce_mailbox_set", targetType: "bounce_mailbox", targetId: id, meta: { practice } });
  });
  return { id, words };
}

export async function checkMailbox(db: Db, by: User | null, now: Date = new Date()): Promise<Refused | { ok: boolean; words: string }> {
  if (by) {
    const refused = serviceUseRefusal(by);
    if (refused) return { error: refused };
  }
  const row = await getMailbox(db);
  if (!row) return { error: MAILBOX_REFUSE.none };
  const password = openMailboxPassword(row.id, row.secretBox);
  if (!password) {
    await markMailbox(db, row, "unreadable", "Its password can no longer be read on this server: enter it again.", now);
    return { ok: false, words: "Its password can no longer be read on this server: enter it again." };
  }
  const tried = await tryMailbox(portFor(row), { host: row.host, port: row.port, security: row.security, username: row.username, password }, row.folder);
  const words = tried.ok ? `Signed in and opened ${row.folder}: ${tried.exists === 1 ? "1 message" : `${tried.exists} messages`} there now.` : tried.words;
  await markMailbox(db, row, tried.ok ? "reading" : "failing", words, now);
  return { ok: tried.ok, words };
}

/** The managers hear once when it starts failing and once when it reads again. */
export async function markMailbox(dbx: DbOrTx, row: BounceMailbox, state: BounceMailbox["state"], words: string, now: Date): Promise<void> {
  await dbx.update(bounceMailboxes).set({ state, stateWords: words, checkedAt: now, updatedAt: now }).where(eq(bounceMailboxes.id, row.id));
  const wasBad = row.state === "failing" || row.state === "unreadable";
  const isBad = state === "failing" || state === "unreadable";
  if (isBad && !wasBad) {
    await tellManagers(dbx, { topic: "trouble", tone: "danger", title: `The bounce mailbox could not be read: ${words}`.slice(0, 200), href: "/settings/sending#mailbox", groupKey: `bounce_mailbox:${row.id}` });
    await writeAudit(dbx, { actor: { type: "system" }, action: "mail.bounce_mailbox_failing", targetType: "bounce_mailbox", targetId: row.id, meta: { state } });
  } else if (wasBad && !isBad) {
    await tellManagers(dbx, { topic: "trouble", tone: "success", title: "The bounce mailbox is being read again.", href: "/settings/sending#mailbox", groupKey: `bounce_mailbox:${row.id}` });
  }
}

export async function removeMailbox(db: Db, by: User, now: Date = new Date()): Promise<Refused | { removed: true; services: string[] }> {
  const refused = serviceUseRefusal(by);
  if (refused) return { error: refused };
  const row = await getMailbox(db);
  if (!row) return { error: MAILBOX_REFUSE.none };
  const services: string[] = [];
  await db.transaction(async (tx) => {
    await tx.update(bounceMailboxes).set({ removedAt: now, secretBox: "", updatedAt: now }).where(eq(bounceMailboxes.id, row.id));
    for (const s of await tx.select({ id: mailServices.id, name: mailServices.name }).from(mailServices).where(and(eq(mailServices.reports, "mailbox"), isNull(mailServices.archivedAt)))) {
      await tx.update(mailServices).set({ reports: "none", reportsSettings: {}, updatedAt: now }).where(eq(mailServices.id, s.id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "mail.service_reports_removed", targetType: "mail_service", targetId: s.id, meta: { why: "bounce_mailbox_removed" } });
      services.push(s.name);
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "mail.bounce_mailbox_removed", targetType: "bounce_mailbox", targetId: row.id, meta: { services: services.length } });
  });
  return { removed: true, services };
}

/** Never its password. */
export interface MailboxView {
  id: string;
  address: string;
  host: string;
  port: number;
  security: MailboxSecurity;
  username: string;
  folder: string;
  afterRead: MailboxAfterRead;
  moveTo: string;
  state: BounceMailbox["state"];
  stateWords: string | null;
  checkedAt: Date | null;
  readAt: Date | null;
  practice: boolean;
  services: Array<{ id: string; name: string }>;
  week: { read: number; matched: number };
}

export async function mailboxView(dbx: DbOrTx, now: Date = new Date()): Promise<MailboxView | null> {
  const row = await getMailbox(dbx);
  if (!row) return null;
  const services = await dbx.select({ id: mailServices.id, name: mailServices.name }).from(mailServices).where(and(eq(mailServices.reports, "mailbox"), isNull(mailServices.archivedAt)));
  const [week] = await dbx
    .select({ read: sql<number>`count(*)::int`, matched: sql<number>`count(*) FILTER (WHERE ${bounceReports.matched} NOT IN ('address_only', 'none'))::int` })
    .from(bounceReports)
    .where(and(eq(bounceReports.mailboxId, row.id), gt(bounceReports.receivedAt, new Date(now.getTime() - 7 * 86_400_000))));
  return {
    id: row.id,
    address: row.address,
    host: row.host,
    port: row.port,
    security: row.security,
    username: row.username,
    folder: row.folder,
    afterRead: row.afterRead,
    moveTo: row.moveTo,
    state: row.state,
    stateWords: row.stateWords,
    checkedAt: row.checkedAt,
    readAt: row.readAt,
    practice: row.practice,
    services,
    week: { read: week?.read ?? 0, matched: week?.matched ?? 0 },
  };
}
