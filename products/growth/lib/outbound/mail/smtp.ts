import { openOutreachSecret, type OutreachMailboxSecret } from "./box";
import { headerOf } from "./practice";
import { OutreachMailError, READ_WHOLE_BYTES, type MailboxProvider, type ReadMessage, type ReadResult, type SentMessage } from "./provider";
import type { OutreachSyncCursor } from "@/lib/db/schema";
import { env } from "@/lib/config/env";
import { MailboxError } from "@/lib/delivery/mailbox/port";
import { mailboxPort } from "@/lib/delivery/mailbox/imapflow";
import { deliveryLookup, smtpConnect } from "@/lib/delivery/drivers/seams";
import { parsePrivateTargets, resolveOutboundAddresses } from "@codefox/shared/net/outbound.ts";

/**
 * The host is vetted by the outbound guard before any socket opens; TLS or STARTTLS, never plain. A server that keeps
 * no Sent of its own gets the message APPENDed there, so what was sent can be found again by its Message-ID. The
 * password is never answered to anything outside this file.
 */

const TIMEOUT_MS = 15_000;

/** Well inside the send's claim. */
export const SENT_COPY_MS = 30_000;
let sentCopyMs = SENT_COPY_MS;
export function setSentCopyDeadlineForTests(ms: number | null): void {
  sentCopyMs = ms ?? SENT_COPY_MS;
}

function sendFailure(err: unknown): OutreachMailError {
  if (err instanceof OutreachMailError) return err;
  const e = err as { code?: string; command?: string; response?: string; responseText?: string; message?: string; rejected?: unknown[] };
  const words = String(e?.responseText || e?.response || e?.message || err).replace(/\s+/g, " ").slice(0, 250);
  if (/AUTH|AUTHENTICATION|credentials|login/i.test(words) || /EAUTH/.test(String(e?.code))) return new OutreachMailError("login", words || "The mail service refused the sign-in.");
  if (/block|policy|blacklist|spam|reputation|5\.7\.[17]|authentication required|not permitted/i.test(words)) return new OutreachMailError("blocked", words);
  if (Array.isArray(e?.rejected) && e.rejected.length > 0) return new OutreachMailError("recipient", words);
  if (e?.code === "ETIMEDOUT" || e?.code === "ESOCKET" || /timeout|timed out/i.test(words)) return new OutreachMailError("unclear", words || "The mail service did not answer in time.");
  if (e?.code === "ECONNECTION" || e?.code === "ECONNREFUSED" || e?.code === "EHOSTUNREACH" || e?.code === "EDNS" || /could not|resolve|reach/i.test(words)) return new OutreachMailError("unreachable", words);
  return new OutreachMailError("unclear", words || "The mail service could not be asked.");
}

function readFailure(err: unknown): OutreachMailError {
  if (err instanceof OutreachMailError) return err;
  if (err instanceof MailboxError) {
    if (err.failure === "login") return new OutreachMailError("login", err.message);
    if (err.failure === "tls") return new OutreachMailError("login", err.message);
    if (err.failure === "folder") return new OutreachMailError("setup", err.message);
    return new OutreachMailError("unreachable", err.message);
  }
  return new OutreachMailError("unreachable", err instanceof Error ? err.message : String(err));
}

/** A host that is not public is refused, unless the operator named it (a company's own relay on a private network). */
async function connection(secret: OutreachMailboxSecret, which: "smtp" | "imap"): Promise<{ host: string; address: string; port: number }> {
  const host = which === "smtp" ? secret.smtp_host : secret.imap_host;
  const port = which === "smtp" ? secret.smtp_port : secret.imap_port;
  const { targets } = parsePrivateTargets(env().OUTREACH_MAIL_PRIVATE_TARGETS);
  try {
    const [first] = await resolveOutboundAddresses(`https://${host}/`, { subject: "outreach mail server", refuseNonPublicHostnames: true, lookup: deliveryLookup(), privateTargets: targets ?? undefined });
    if (!first) throw new Error(`${host} did not resolve.`);
    return { host, address: first.address, port };
  } catch (err) {
    const words = err instanceof Error ? err.message : String(err);
    return Promise.reject(new OutreachMailError("unreachable", words));
  }
}

/** The refusal when the box no longer opens. */
function secretOf(mailboxId: string, box: string): OutreachMailboxSecret {
  const secret = openOutreachSecret(mailboxId, box);
  if (!secret) throw new OutreachMailError("setup", "Its connection can no longer be opened. Enter its password again on its page.");
  return secret;
}

async function imapSession(mailboxId: string, box: string) {
  const secret = secretOf(mailboxId, box);
  const { host, address, port } = await connection(secret, "imap");
  try {
    return await mailboxPort.connect({ host, address, port, security: secret.security, username: secret.user, password: secret.password });
  } catch (err) {
    throw readFailure(err);
  }
}

const bare = (id: string) => id.trim().replace(/^<|>$/g, "");

export function smtpProvider(mailboxId: string, secretBox: string): MailboxProvider {
  return {
    async send(raw, ids): Promise<SentMessage> {
      const secret = secretOf(mailboxId, secretBox);
      const { host, address, port } = await connection(secret, "smtp");
      const info = (await smtpConnect({
        host: address,
        port,
        secure: secret.security === "tls",
        requireTLS: secret.security === "starttls" ? true : undefined,
        tls: { servername: host },
        auth: { user: secret.user, pass: secret.password },
        connectionTimeout: TIMEOUT_MS,
        greetingTimeout: TIMEOUT_MS,
        socketTimeout: 60_000,
      }).sendMail({
        raw,
        envelope: { from: headerOf(raw, "From") ?? secret.user, to: headerOf(raw, "To") ?? "" },
      } as never).catch((err: unknown) => {
        throw sendFailure(err);
      })) as { messageId?: unknown } | null;
      const messageId = typeof info?.messageId === "string" ? info.messageId : null;
      // The SMTP server took it: from here the answer is "sent", whatever the copy step does. A throw now would tell the
      // engine nothing went, and it would send the same email again.
      const copied = (async (): Promise<SentMessage | null> => {
        // A server that keeps no Sent of its own gets the message APPENDed, so findSent finds it.
        const sent = await this.findSent(ids.messageId);
        if (sent) return sent;
        const session = await imapSession(mailboxId, secretBox);
        try {
          await session.append("Sent", raw);
        } finally {
          await session.close().catch(() => undefined);
        }
        return null;
      })().catch(() => null); // The message went; only the copy is missing. The read says so on its own.
      // One deadline over the whole copy step: two IMAP sessions could otherwise outlast the send's claim. Past it the send
      // answers "sent" and the copy finishes, or not, on its own.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), sentCopyMs);
      });
      const sent = await Promise.race([copied, late]);
      clearTimeout(timer);
      if (sent) return sent;
      return { providerId: messageId ?? ids.messageId, threadId: ids.threadId ?? null };
    },

    async findSent(messageId): Promise<SentMessage | null> {
      const session = await imapSession(mailboxId, secretBox);
      try {
        const found = await session.search("Sent", { name: "Message-ID", value: bare(messageId) });
        if (found.length === 0) return null;
        return { providerId: String(found[0]!.uid), threadId: null };
      } catch (err) {
        // No Sent folder yet: nothing was kept, so nothing is found.
        const failure = readFailure(err);
        if (failure.failure === "setup") return null;
        throw failure;
      } finally {
        await session.close().catch(() => undefined);
      }
    },

    async readSince(cursor, limit = 50): Promise<ReadResult> {
      const was = cursor?.kind === "imap" ? cursor : null;
      const session = await imapSession(mailboxId, secretBox);
      const close = () => session.close().catch(() => undefined);
      try {
        // The sizes first; each source is fetched only when its message is taken. The session stays open for that, until
        // `done`.
        const message = (folder: string, providerId: string, junk = false) => (m: { uid: number; size: number }): ReadMessage => ({
          providerId,
          threadId: null,
          ...(junk ? { junk: true } : {}),
          // An empty source is a message expunged since its size was read: gone, so skipped.
          load: () =>
            session.sourceOf(folder, m.uid, m.size > READ_WHOLE_BYTES ? READ_WHOLE_BYTES : undefined).then(
              (source) => source || null,
              (err: unknown) => Promise.reject(readFailure(err)),
            ),
        });
        const box = await session.open("INBOX");
        // A renumbered folder starts again from its end: nothing old is read as new.
        const after = was && was.uid_validity === box.uidValidity ? was.last_uid : box.uidNext - 1;
        const inbox = await session.sizesAfter(after, limit);
        const messages: ReadMessage[] = inbox.map((m) => message("INBOX", String(m.uid))(m));
        // A report or a reply is read wherever the server files it. A first read of Junk, or a renumbered one, starts from
        // its end.
        const junkPath = await session.junkFolder();
        let junk: Extract<OutreachSyncCursor, { kind: "imap" }>["junk"];
        if (junkPath) {
          const j = await session.open(junkPath);
          const wasJunk = was?.junk && was.junk.folder === junkPath && was.junk.uid_validity === j.uidValidity ? was.junk.last_uid : j.uidNext - 1;
          const found = await session.sizesAfter(wasJunk, limit);
          messages.push(...found.map((m) => message(junkPath, `${junkPath}:${m.uid}`, true)(m)));
          junk = { folder: junkPath, uid_validity: j.uidValidity, last_uid: found.at(-1)?.uid ?? wasJunk };
        }
        if (messages.length === 0) await close();
        return {
          messages,
          cursor: { kind: "imap", uid_validity: box.uidValidity, last_uid: inbox.at(-1)?.uid ?? after, ...(junk ? { junk } : {}) },
          renumbered: was !== null && was.uid_validity !== box.uidValidity,
          done: close,
        };
      } catch (err) {
        await close();
        throw readFailure(err);
      }
    },

    async verify(): Promise<void> {
      const secret = secretOf(mailboxId, secretBox);
      const { host, address, port } = await connection(secret, "smtp");
      const transport = smtpConnect({
        host: address,
        port,
        secure: secret.security === "tls",
        requireTLS: secret.security === "starttls" ? true : undefined,
        tls: { servername: host },
        auth: { user: secret.user, pass: secret.password },
        connectionTimeout: TIMEOUT_MS,
        greetingTimeout: TIMEOUT_MS,
        socketTimeout: TIMEOUT_MS,
      }) as { verify?: () => Promise<unknown>; close?: () => void };
      try {
        await (transport.verify?.() ?? Promise.resolve()).catch((err: unknown) => {
          throw sendFailure(err);
        });
      } finally {
        transport.close?.();
      }
      const session = await imapSession(mailboxId, secretBox);
      await session.close();
    },
  };
}
