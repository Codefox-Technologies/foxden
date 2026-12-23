import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { env } from "@/lib/config/env";
import { MailboxError, type MailboxPort, type MailboxSession } from "./port";

/**
 * Allowed only while `EMAIL_FILE_DIR` is set. A script beside it makes it misbehave; a changed `uidValidity` means
 * the server renumbered the folder.
 */
export interface PracticeMailboxScript {
  refuseLogin?: boolean;
  unreachable?: boolean;
  uidValidity?: number;
}

const root = (): string | null => {
  const dir = env().EMAIL_FILE_DIR;
  return dir ? path.join(dir, "mailbox") : null;
};

export const practiceMailboxAllowed = (): boolean => root() !== null;

const folderDir = (dir: string, folder: string) => path.join(dir, "folders", folder.replace(/[^A-Za-z0-9 _-]/g, "_"));

function readJson<T>(file: string, empty: T): T {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : empty;
  } catch {
    return empty;
  }
}

export function readPracticeMailboxScript(): PracticeMailboxScript {
  const dir = root();
  return dir ? readJson<PracticeMailboxScript>(path.join(dir, "script.json"), {}) : {};
}

export function dropInPracticeMailbox(eml: string, folder = "INBOX"): number {
  const dir = root();
  if (!dir) throw new Error("This server has no test mailbox.");
  const counter = path.join(dir, "uidnext");
  const uid = Number(existsSync(counter) ? readFileSync(counter, "utf8") : "1") || 1;
  mkdirSync(folderDir(dir, folder), { recursive: true });
  writeFileSync(path.join(folderDir(dir, folder), `${uid}.eml`), eml);
  writeFileSync(counter, String(uid + 1));
  return uid;
}

export function practiceFolder(folder: string): { uids: number[]; seen: number[] } {
  const dir = root();
  const at = dir ? folderDir(dir, folder) : null;
  if (!at || !existsSync(at)) return { uids: [], seen: [] };
  const uids = readdirSync(at)
    .filter((n) => n.endsWith(".eml"))
    .map((n) => Number(n.slice(0, -4)))
    .sort((a, b) => a - b);
  return { uids, seen: readJson<number[]>(path.join(at, ".seen.json"), []) };
}

/** One header's value of a raw message (its first occurrence, folded lines unfolded), or null. */
function headerValue(raw: string, name: string): string | null {
  const end = raw.search(/\r?\n\r?\n/);
  const head = (end === -1 ? raw : raw.slice(0, end)).replace(/\r?\n[ \t]+/g, " ");
  const want = name.toLowerCase();
  for (const line of head.split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at > 0 && line.slice(0, at).trim().toLowerCase() === want) return line.slice(at + 1).trim();
  }
  return null;
}

export const practiceMailboxPort: MailboxPort = {
  async connect(conn) {
    const dir = root();
    if (!dir) throw new MailboxError("unreachable", "This is a practice mailbox, and this server has no test mailbox.");
    const script = readPracticeMailboxScript();
    if (script.unreachable) throw new MailboxError("unreachable", `${conn.host} did not answer.`);
    if (script.refuseLogin) throw new MailboxError("login", `${conn.host} refused the sign-in: AUTHENTICATIONFAILED Invalid credentials`);
    let open: string | null = null;
    const session: MailboxSession = {
      async open(folder) {
        const at = folderDir(dir, folder);
        if (folder !== "INBOX" && !existsSync(at)) throw new MailboxError("folder", `There is no folder called ${folder}.`);
        mkdirSync(at, { recursive: true });
        open = at;
        const { uids } = practiceFolder(folder);
        const next = Number(existsSync(path.join(dir, "uidnext")) ? readFileSync(path.join(dir, "uidnext"), "utf8") : "1") || 1;
        return { uidValidity: script.uidValidity ?? 1, uidNext: next, exists: uids.length };
      },
      async fetchAfter(after, limit) {
        if (!open) throw new MailboxError("folder", "No folder is open.");
        const at = open;
        return readdirSync(at)
          .filter((n) => n.endsWith(".eml"))
          .map((n) => Number(n.slice(0, -4)))
          .filter((uid) => uid > after)
          .sort((a, b) => a - b)
          .slice(0, limit)
          .map((uid) => ({ uid, source: readFileSync(path.join(at, `${uid}.eml`), "utf8") }));
      },
      async sizesAfter(after, limit) {
        if (!open) throw new MailboxError("folder", "No folder is open.");
        const at = open;
        return readdirSync(at)
          .filter((n) => n.endsWith(".eml"))
          .map((n) => Number(n.slice(0, -4)))
          .filter((uid) => uid > after)
          .sort((a, b) => a - b)
          .slice(0, limit)
          .map((uid) => ({ uid, size: statSync(path.join(at, `${uid}.eml`)).size }));
      },
      async sourceOf(folder, uid, maxBytes) {
        const whole = readFileSync(path.join(folderDir(dir, folder), `${uid}.eml`));
        return (maxBytes ? whole.subarray(0, maxBytes) : whole).toString("utf8");
      },
      async junkFolder() {
        return existsSync(folderDir(dir, "Junk")) ? "Junk" : null;
      },
      async settle(uids, how) {
        if (!open) return;
        const at = open;
        if (how.afterRead === "move") {
          const to = folderDir(dir, how.moveTo);
          mkdirSync(to, { recursive: true });
          for (const uid of uids) if (existsSync(path.join(at, `${uid}.eml`))) renameSync(path.join(at, `${uid}.eml`), path.join(to, `${uid}.eml`));
        } else if (how.afterRead === "delete") {
          for (const uid of uids) rmSync(path.join(at, `${uid}.eml`), { force: true });
        } else {
          const file = path.join(at, ".seen.json");
          writeFileSync(file, JSON.stringify([...new Set([...readJson<number[]>(file, []), ...uids])]));
        }
      },
      async search(folder, by) {
        const at = folderDir(dir, folder);
        if (folder !== "INBOX" && !existsSync(at)) throw new MailboxError("folder", `There is no folder called ${folder}.`);
        return readdirSync(at)
          .filter((n) => n.endsWith(".eml"))
          .map((n) => Number(n.slice(0, -4)))
          .sort((a, b) => a - b)
          .map((uid) => ({ uid, source: readFileSync(path.join(at, `${uid}.eml`), "utf8") }))
          .filter((m) => headerValue(m.source, by.name)?.includes(by.value) ?? false);
      },
      async append(folder, source) {
        const at = folderDir(dir, folder);
        mkdirSync(at, { recursive: true });
        const counter = path.join(dir, "uidnext");
        const uid = Number(existsSync(counter) ? readFileSync(counter, "utf8") : "1") || 1;
        writeFileSync(path.join(at, `${uid}.eml`), source);
        writeFileSync(counter, String(uid + 1));
      },
      async close() {
        open = null;
      },
    };
    return session;
  },
};

export type PracticeReturn = "hard" | "soft" | "complaint";

/** Each quotes the message's own headers, so the reference it carried comes back with it. */
export function practiceReturnEml(input: { kind: PracticeReturn; to: string; bounceAddress: string; from: string; subject: string; headers: Record<string, string>; messageId: string | null; at: Date }): string {
  const boundary = `practice.${input.at.getTime().toString(36)}.${input.to.replace(/[^a-z0-9]/gi, "")}`;
  const date = input.at.toUTCString();
  const quoted = [
    `Return-Path: <${input.bounceAddress}>`,
    `From: ${input.from}`,
    `To: ${input.to}`,
    `Subject: ${input.subject}`,
    ...(input.messageId ? [`Message-ID: ${input.messageId}`] : []),
    ...(input.headers["X-Foxden-Ref"] ? [`X-Foxden-Ref: ${input.headers["X-Foxden-Ref"]}`] : []),
    `Date: ${date}`,
  ].join("\n");
  if (input.kind === "complaint") {
    return [
      "From: Feedback Loop <fbl@isp.practice.invalid>",
      `To: ${input.bounceAddress}`,
      `Subject: FW: ${input.subject}`,
      `Date: ${date}`,
      "MIME-Version: 1.0",
      `Content-Type: multipart/report; report-type=feedback-report; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      'Content-Type: text/plain; charset="US-ASCII"',
      "",
      "This is an email abuse report for a message the practice relay carried.",
      "",
      `--${boundary}`,
      "Content-Type: message/feedback-report",
      "",
      "Feedback-Type: abuse",
      "Version: 1",
      `Original-Mail-From: <${input.bounceAddress}>`,
      `Original-Rcpt-To: <${input.to}>`,
      "",
      `--${boundary}`,
      "Content-Type: message/rfc822",
      "",
      quoted,
      "",
      "(the message)",
      "",
      `--${boundary}--`,
      "",
    ].join("\n");
  }
  const [status, said] = input.kind === "hard" ? ["5.1.1", `550 5.1.1 <${input.to}>: Recipient address rejected: User unknown`] : ["5.2.2", `552 5.2.2 <${input.to}>: Mailbox full`];
  return [
    "Return-Path: <>",
    "From: MAILER-DAEMON@mx.practice.invalid (Mail Delivery System)",
    `To: ${input.bounceAddress}`,
    "Subject: Undelivered Mail Returned to Sender",
    `Date: ${date}`,
    "Auto-Submitted: auto-replied",
    "MIME-Version: 1.0",
    `Content-Type: multipart/report; report-type=delivery-status; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=us-ascii",
    "",
    "Your message could not be delivered to one or more recipients.",
    "",
    `--${boundary}`,
    "Content-Type: message/delivery-status",
    "",
    "Reporting-MTA: dns; mx.practice.invalid",
    "",
    `Final-Recipient: rfc822; ${input.to}`,
    "Action: failed",
    `Status: ${status}`,
    `Diagnostic-Code: smtp; ${said}`,
    "",
    `--${boundary}`,
    "Content-Type: text/rfc822-headers",
    "",
    quoted,
    "",
    `--${boundary}--`,
    "",
  ].join("\n");
}
