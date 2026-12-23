import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { env } from "@/lib/config/env";
import { PRACTICE_MAILBOX_REFUSAL } from "../words";
import { OutreachMailError, type MailboxProvider, type SentMessage } from "./provider";

/**
 * For the tests, the preview and the demo only: allowed while `EMAIL_FILE_DIR` is set, and on a real server every
 * call refuses rather than pretend it sent or read anything. `script.json` beside a mailbox makes it misbehave
 * (`refuseLogin`, `unreachable`, `uidValidity`).
 */
export interface PracticeOutreachScript {
  refuseLogin?: boolean;
  unreachable?: boolean;
  uidValidity?: number;
}

const root = (): string | null => {
  const dir = env().EMAIL_FILE_DIR;
  return dir ? path.join(dir, "outreach") : null;
};

export const practiceOutreachAllowed = (): boolean => root() !== null;

const boxDir = (dir: string, mailboxId: string) => path.join(dir, mailboxId.replace(/[^A-Za-z0-9_-]/g, "_"));

function readJson<T>(file: string, empty: T): T {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : empty;
  } catch {
    return empty;
  }
}

/** Refused on a server with no test mailbox. */
function boxOrRefuse(mailboxId: string): string {
  const dir = root();
  if (!dir) throw new OutreachMailError("setup", PRACTICE_MAILBOX_REFUSAL);
  return boxDir(dir, mailboxId);
}

export function readPracticeOutreachScript(mailboxId: string): PracticeOutreachScript {
  const dir = root();
  return dir ? readJson<PracticeOutreachScript>(path.join(boxDir(dir, mailboxId), "script.json"), {}) : {};
}

/** Its first occurrence, folded lines unfolded. */
export function headerOf(raw: string, name: string): string | null {
  const end = raw.search(/\r?\n\r?\n/);
  const head = (end === -1 ? raw : raw.slice(0, end)).replace(/\r?\n[ \t]+/g, " ");
  const want = name.toLowerCase();
  for (const line of head.split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at > 0 && line.slice(0, at).trim().toLowerCase() === want) return line.slice(at + 1).trim();
  }
  return null;
}

/** Without its angle brackets or spaces. */
const bare = (id: string) => id.trim().replace(/^<|>$/g, "");

const numbered = (at: string): number[] =>
  existsSync(at)
    ? readdirSync(at)
        .filter((n) => /^\d+\.eml$/.test(n))
        .map((n) => Number(n.slice(0, -4)))
        .sort((a, b) => a - b)
    : [];

function signIn(mailboxId: string): { box: string; script: PracticeOutreachScript } {
  const box = boxOrRefuse(mailboxId);
  const script = readPracticeOutreachScript(mailboxId);
  if (script.unreachable) throw new OutreachMailError("unreachable", "The practice mail server did not answer.");
  if (script.refuseLogin) throw new OutreachMailError("login", "The practice mail server refused the sign-in: AUTHENTICATIONFAILED Invalid credentials");
  return { box, script };
}

export function practiceProvider(mailboxId: string): MailboxProvider {
  return {
    async send(raw, ids) {
      const { box } = signIn(mailboxId);
      const sent = path.join(box, "sent");
      mkdirSync(sent, { recursive: true });
      const n = (numbered(sent).at(-1) ?? 0) + 1;
      const providerId = `practice-${n}`;
      const threadId = ids.threadId ?? providerId;
      writeFileSync(path.join(sent, `${n}.eml`), raw);
      writeFileSync(path.join(sent, `${n}.json`), JSON.stringify({ threadId }));
      return { providerId, threadId };
    },

    async findSent(messageId) {
      const { box } = signIn(mailboxId);
      const sent = path.join(box, "sent");
      for (const n of numbered(sent)) {
        const id = headerOf(readFileSync(path.join(sent, `${n}.eml`), "utf8"), "Message-ID");
        if (id && bare(id) === bare(messageId)) {
          const meta = readJson<{ threadId?: string }>(path.join(sent, `${n}.json`), {});
          return { providerId: `practice-${n}`, threadId: meta.threadId ?? null } satisfies SentMessage;
        }
      }
      return null;
    },

    async readSince(cursor, limit = 50) {
      const { box, script } = signIn(mailboxId);
      const inbox = path.join(box, "inbox");
      const uidValidity = script.uidValidity ?? 1;
      const uids = numbered(inbox);
      const last = Math.max(Number(readJson<number>(path.join(box, "uidnext"), 1)) - 1, uids.at(-1) ?? 0);
      // A first read, or a folder renumbered since the cursor: start from its end.
      if (!cursor || cursor.kind !== "imap" || cursor.uid_validity !== uidValidity) {
        return { messages: [], cursor: { kind: "imap", uid_validity: uidValidity, last_uid: last }, renumbered: Boolean(cursor) };
      }
      const page = uids.filter((uid) => uid > cursor.last_uid).slice(0, limit);
      return {
        messages: page.map((uid) => ({ providerId: `${uidValidity}:${uid}`, threadId: null, ...(existsSync(path.join(inbox, `${uid}.junk`)) ? { junk: true } : {}), load: async () => (existsSync(path.join(inbox, `${uid}.eml`)) ? readFileSync(path.join(inbox, `${uid}.eml`), "utf8") : null) })),
        cursor: { kind: "imap", uid_validity: uidValidity, last_uid: page.at(-1) ?? cursor.last_uid },
        renumbered: false,
      };
    },

    async verify() {
      signIn(mailboxId);
    },
  };
}

