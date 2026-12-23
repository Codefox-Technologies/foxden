import { ImapFlow } from "imapflow";
import { MailboxError, type MailboxPort, type MailboxSession } from "./port";

/**
 * TLS from the first byte on 993, or STARTTLS required, never plain: the password would cross the network in clear; a
 * certificate that does not verify is refused. It never sends, answers or forwards.
 */
const TIMEOUT_MS = 15_000;
const JUNK_NAMES = /^(junk|spam|junk e-?mail|bulk mail)$/i;

function failure(err: unknown): MailboxError {
  if (err instanceof MailboxError) return err;
  const e = err as { authenticationFailed?: boolean; code?: string; message?: string; responseText?: string };
  const words = (e?.responseText || e?.message || String(err)).replace(/\s+/g, " ").slice(0, 200);
  if (e?.authenticationFailed) return new MailboxError("login", words);
  if (typeof e?.code === "string" && /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(e.code)) return new MailboxError("tls", words);
  if (/greeting|unexpected|parse|protocol/i.test(words)) return new MailboxError("protocol", words);
  return new MailboxError("unreachable", words);
}

export const mailboxPort: MailboxPort = {
  async connect(conn) {
    const client = new ImapFlow({
      // The address the outbound guard vetted, with the name for TLS.
      host: conn.address ?? conn.host,
      port: conn.port,
      secure: conn.security === "tls",
      doSTARTTLS: conn.security === "starttls" ? true : undefined,
      auth: { user: conn.username, pass: conn.password },
      tls: { rejectUnauthorized: true, servername: conn.host },
      logger: false,
      disableAutoIdle: true,
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: 60_000,
    });
    try {
      await client.connect();
    } catch (err) {
      throw failure(err);
    }
    let folder: string | null = null;
    const session: MailboxSession = {
      async open(path) {
        try {
          const box = await client.mailboxOpen(path);
          folder = path;
          return { uidValidity: Number(box.uidValidity), uidNext: box.uidNext, exists: box.exists };
        } catch (err) {
          const e = err as { authenticationFailed?: boolean; serverResponseCode?: string };
          if (!e?.authenticationFailed && client.usable) throw new MailboxError("folder", `There is no folder called ${path}, or it cannot be opened.`);
          throw failure(err);
        }
      },
      async search(path, by) {
        try {
          if (folder !== path) {
            await client.mailboxOpen(path);
            folder = path;
          }
          const found = (await client.search({ header: { [by.name]: by.value } }, { uid: true })) || [];
          const uids = [...new Set(found)].sort((a, b) => a - b);
          const out: Array<{ uid: number; source: Uint8Array }> = [];
          if (uids.length > 0) {
            for await (const msg of client.fetch(uids.join(","), { uid: true, source: true }, { uid: true })) {
              if (msg.source) out.push({ uid: msg.uid, source: msg.source });
            }
          }
          return out.sort((a, b) => a.uid - b.uid);
        } catch (err) {
          const e = err as { authenticationFailed?: boolean; responseText?: string; serverResponseCode?: string };
          const words = String(e?.responseText ?? (err as { message?: string })?.message ?? "");
          if (!e?.authenticationFailed && client.usable && /NONEXISTENT|No such mailbox/i.test(words)) {
            throw new MailboxError("folder", `There is no folder called ${path}, or it cannot be opened.`);
          }
          throw failure(err);
        }
      },
      async append(path, source) {
        try {
          const done = await client.append(path, source);
          if (done === false) throw new Error("The server refused the append.");
        } catch (err) {
          const e = err as { serverResponseCode?: string; responseText?: string; authenticationFailed?: boolean };
          // TRYCREATE: the folder is not there yet, so make it and put the message in again.
          if (e?.serverResponseCode === "TRYCREATE" || /TRYCREATE|NONEXISTENT/i.test(String(e?.responseText ?? ""))) {
            await client.mailboxCreate(path).catch(() => undefined);
            const done = await client.append(path, source);
            if (done === false) throw new Error("The server refused the append.");
            return;
          }
          throw failure(err);
        }
      },
      async fetchAfter(after, limit) {
        if (!folder) throw new MailboxError("folder", "No folder is open.");
        const out: Array<{ uid: number; source: Uint8Array }> = [];
        try {
          // The UIDs first, then the sources of the first `limit`: a flood to the bounce address never comes into memory whole.
          const found = (await client.search({ uid: `${after + 1}:*` }, { uid: true })) || [];
          const take = [...new Set(found)].filter((uid) => uid > after).sort((a, b) => a - b).slice(0, limit);
          if (take.length === 0) return [];
          for await (const msg of client.fetch(take.join(","), { uid: true, source: true }, { uid: true })) {
            if (msg.uid <= after || !msg.source) continue;
            out.push({ uid: msg.uid, source: msg.source });
          }
        } catch (err) {
          throw failure(err);
        }
        return out.sort((a, b) => a.uid - b.uid);
      },
      async sizesAfter(after, limit) {
        if (!folder) throw new MailboxError("folder", "No folder is open.");
        const out: Array<{ uid: number; size: number }> = [];
        try {
          const found = (await client.search({ uid: `${after + 1}:*` }, { uid: true })) || [];
          const take = [...new Set(found)].filter((uid) => uid > after).sort((a, b) => a - b).slice(0, limit);
          if (take.length === 0) return [];
          for await (const msg of client.fetch(take.join(","), { uid: true, size: true }, { uid: true })) {
            if (msg.uid > after) out.push({ uid: msg.uid, size: Number(msg.size ?? 0) });
          }
        } catch (err) {
          throw failure(err);
        }
        return out.sort((a, b) => a.uid - b.uid);
      },
      async sourceOf(path, uid, maxBytes) {
        try {
          if (folder !== path) {
            await client.mailboxOpen(path);
            folder = path;
          }
          const msg = await client.fetchOne(String(uid), { uid: true, source: maxBytes ? { start: 0, maxLength: maxBytes } : true }, { uid: true });
          return msg && msg.source ? Buffer.from(msg.source).toString("utf8") : "";
        } catch (err) {
          throw failure(err);
        }
      },
      async junkFolder() {
        try {
          const all = await client.list();
          const junk = all.find((f) => f.specialUse === "\\Junk") ?? all.find((f) => JUNK_NAMES.test(f.path));
          return junk?.path ?? null;
        } catch (err) {
          throw failure(err);
        }
      },
      async settle(uids, how) {
        if (!folder || uids.length === 0) return;
        const range = uids.join(",");
        try {
          if (how.afterRead === "move") {
            await client.mailboxCreate(how.moveTo).catch(() => undefined);
            await client.messageMove(range, how.moveTo, { uid: true });
          } else if (how.afterRead === "delete") {
            await client.messageDelete(range, { uid: true });
          } else {
            await client.messageFlagsAdd(range, ["\\Seen"], { uid: true });
          }
        } catch (err) {
          throw failure(err);
        }
      },
      async close() {
        await client.logout().catch(() => client.close());
      },
    };
    return session;
  },
};
