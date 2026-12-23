import { ProviderApiError } from "@codefox/shared/integrations/errors.ts";
import { gmailFindByMessageId, gmailGetMessage, gmailGetRaw, gmailHistorySince, gmailProfile, gmailSendRaw } from "@codefox/shared/integrations/google-api.ts";
import type { OutreachSyncCursor } from "@/lib/db/schema";
import { OAUTH_REFUSE } from "../mail-words";
import { REPORT_PARTS, sourceFromParts } from "./partial";
import { OutreachMailError, READ_WHOLE_BYTES, type MailboxProvider, type ReadMessage, type ReadResult } from "./provider";
import { accessTokenFor, callOptions, providerFailure } from "./tokens";

/**
 * Sent as `raw`, so its own headers go untouched. A first read starts from the mailbox's history id now. Through the
 * shared integrations only, with the mailbox's own token.
 */
interface GmailPart {
  mimeType?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { data?: string };
  parts?: GmailPart[];
}

function partsOf(payload: GmailPart | undefined): Array<{ type: string; text: string }> {
  const all: GmailPart[] = [];
  const walk = (p: GmailPart | undefined) => {
    if (!p) return;
    all.push(p);
    for (const c of p.parts ?? []) walk(c);
  };
  walk(payload);
  const withData = all.filter((p) => p.body?.data);
  const text = withData.find((p) => p.mimeType === "text/plain") ?? withData.find((p) => p.mimeType === "text/html");
  return withData.filter((p) => p === text || REPORT_PARTS.has(p.mimeType ?? "")).map((p) => ({ type: p.mimeType ?? "text/plain", text: Buffer.from(p.body!.data!, "base64url").toString("utf8") }));
}

/** The inbox or Spam; one Gmail gives no labels for is read, to lose nothing. */
const readLabel = (labels: readonly string[] | undefined) => !labels || labels.includes("INBOX") || labels.includes("SPAM");

export function gmailProvider(mailboxId: string, address: string): MailboxProvider {
  const token = () => accessTokenFor(mailboxId);
  const fail = async (err: unknown, sending = false): Promise<never> => {
    throw await providerFailure(mailboxId, err, sending);
  };

  /** Null when it is gone: history lists it again on every read, so a not-found here must skip it, never fail the read. */
  async function loadOne(id: string): Promise<string | null> {
    const t = await token();
    try {
      const { sizeEstimate } = await gmailGetMessage<{ sizeEstimate?: number }>(t, id, "minimal", callOptions());
      if ((sizeEstimate ?? 0) <= READ_WHOLE_BYTES) return (await gmailGetRaw(t, id, callOptions())).raw;
      // `full` carries a part's bytes only where it is small and no attachment: an attachment comes as an id, never
      // fetched.
      const full = await gmailGetMessage<{ payload?: GmailPart }>(t, id, "full", callOptions());
      return sourceFromParts(full.payload?.headers ?? [], partsOf(full.payload));
    } catch (err) {
      if (err instanceof ProviderApiError && err.kind === "not_found") return null;
      throw err;
    }
  }

  async function fromNow(t: string, renumbered: boolean): Promise<ReadResult> {
    const profile = await gmailProfile(t, callOptions());
    return { messages: [], cursor: { kind: "gmail", history_id: profile.historyId }, renumbered };
  }

  return {
    async send(raw, ids) {
      const t = await token();
      try {
        const sent = await gmailSendRaw(t, raw, ids.threadId ?? null, callOptions());
        return { providerId: sent.id, threadId: sent.threadId ?? null };
      } catch (err) {
        return fail(err, true);
      }
    },

    async findSent(messageId) {
      const t = await token();
      try {
        const found = await gmailFindByMessageId(t, messageId, callOptions());
        return found ? { providerId: found.id, threadId: found.threadId ?? null } : null;
      } catch (err) {
        return fail(err);
      }
    },

    async readSince(cursor: OutreachSyncCursor | null, limit = 50): Promise<ReadResult> {
      const t = await token();
      try {
        if (!cursor || cursor.kind !== "gmail") return await fromNow(t, false);
        const ids: Array<{ id: string; threadId: string | null; junk: boolean }> = [];
        let next = cursor.history_id;
        let pageToken: string | undefined;
        do {
          // A report or a "remove me" Gmail filed as spam is read too; what the mailbox sent or drafted is not.
          const page = await gmailHistorySince(t, cursor.history_id, { pageToken }, callOptions());
          for (const record of page.history ?? []) {
            if (ids.length >= limit) break;
            for (const added of record.messagesAdded ?? []) {
              if (!readLabel(added.message.labelIds) || ids.some((i) => i.id === added.message.id)) continue;
              const labels = added.message.labelIds ?? [];
              ids.push({ id: added.message.id, threadId: added.message.threadId ?? null, junk: labels.includes("SPAM") && !labels.includes("INBOX") });
            }
            next = record.id;
          }
          if (ids.length >= limit) break;
          next = page.historyId;
          pageToken = page.nextPageToken;
        } while (pageToken);
        const messages: ReadMessage[] = ids.map((id) => ({ providerId: id.id, threadId: id.threadId, ...(id.junk ? { junk: true } : {}), load: () => loadOne(id.id).catch(fail) }));
        return { messages, cursor: { kind: "gmail", history_id: next }, renumbered: false };
      } catch (err) {
        // A history id Gmail no longer keeps: start again from now, and say so.
        if (err instanceof ProviderApiError && err.kind === "not_found") return fromNow(t, true).catch(fail);
        return fail(err);
      }
    },

    async verify() {
      const t = await token();
      let signedIn: string;
      try {
        signedIn = (await gmailProfile(t, callOptions())).emailAddress.toLowerCase();
      } catch (err) {
        return fail(err);
      }
      if (signedIn !== address) throw new OutreachMailError("setup", OAUTH_REFUSE.otherAccount(signedIn, address));
    },
  };
}
