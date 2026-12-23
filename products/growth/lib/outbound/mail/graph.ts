import { ProviderApiError } from "@codefox/shared/integrations/errors.ts";
import { graphFindByInternetMessageId, graphGetMime, graphInboxDelta, graphMe, graphMessageHeadersAndText, graphMessageSize, graphSendMime } from "@codefox/shared/integrations/graph-api.ts";
import type { OutreachSyncCursor } from "@/lib/db/schema";
import { OAUTH_REFUSE } from "../mail-words";
import { sourceFromParts } from "./partial";
import { OutreachMailError, READ_WHOLE_BYTES, type MailboxProvider, type ReadMessage, type ReadResult } from "./provider";
import { accessTokenFor, callOptions, providerFailure } from "./tokens";

/**
 * Sent as MIME: Graph's JSON form takes only `x-` headers, and `List-Unsubscribe-Post` must go. Graph answers a send
 * with no id of its own, so a sent message is named by its Message-ID until it is found. A first read starts from
 * now.
 */
export function graphProvider(mailboxId: string, address: string): MailboxProvider {
  const token = () => accessTokenFor(mailboxId);
  const fail = async (err: unknown, sending = false): Promise<never> => {
    throw await providerFailure(mailboxId, err, sending);
  };

  /** Its size first, then whole, or a large one's headers and text. Null when it is gone. */
  async function loadOne(id: string): Promise<string | null> {
    const t = await token();
    try {
      const size = await graphMessageSize(t, id, callOptions());
      if (size === null || size <= READ_WHOLE_BYTES) return await graphGetMime(t, id, callOptions());
      const { headers, text } = await graphMessageHeadersAndText(t, id, callOptions());
      return sourceFromParts(headers, [{ type: "text/plain", text }]);
    } catch (err) {
      if (err instanceof ProviderApiError && err.kind === "not_found") return null;
      throw err;
    }
  }

  /** Every page is walked for its link, nothing older read. */
  async function startOf(t: string, folder: "inbox" | "junkemail"): Promise<string> {
    let page = await graphInboxDelta(t, null, { ...callOptions(), since: new Date().toISOString(), folder });
    while (!page.deltaLink && page.nextLink) page = await graphInboxDelta(t, page.nextLink, callOptions());
    if (!page.deltaLink) throw new OutreachMailError("unreachable", "Microsoft did not hand back where to read from next.");
    return page.deltaLink;
  }

  async function fromNow(t: string, renumbered: boolean): Promise<ReadResult> {
    return { messages: [], cursor: { kind: "graph", delta_link: await startOf(t, "inbox"), junk_link: await startOf(t, "junkemail") }, renumbered };
  }

  async function changes(t: string, from: string, limit: number, junk = false): Promise<{ messages: ReadMessage[]; next: string }> {
    const messages: ReadMessage[] = [];
    let link = from;
    for (;;) {
      const page = await graphInboxDelta(t, link, callOptions());
      for (const m of page.messages) messages.push({ providerId: m.id, threadId: m.conversationId ?? null, ...(junk ? { junk: true } : {}), load: () => loadOne(m.id).catch(fail) });
      // A next link or the round's delta link: either is where the following read starts.
      if (page.deltaLink) return { messages, next: page.deltaLink };
      if (!page.nextLink) throw new OutreachMailError("unreachable", "Microsoft did not hand back where to read from next.");
      if (messages.length >= limit) return { messages, next: page.nextLink };
      link = page.nextLink;
    }
  }

  return {
    async send(raw, ids) {
      const t = await token();
      try {
        await graphSendMime(t, raw, callOptions());
        return { providerId: ids.messageId, threadId: null };
      } catch (err) {
        return fail(err, true);
      }
    },

    async findSent(messageId) {
      const t = await token();
      try {
        const found = await graphFindByInternetMessageId(t, messageId, callOptions());
        return found ? { providerId: found.id, threadId: found.conversationId ?? null } : null;
      } catch (err) {
        return fail(err);
      }
    },

    async readSince(cursor: OutreachSyncCursor | null, limit = 50): Promise<ReadResult> {
      const t = await token();
      try {
        if (!cursor || cursor.kind !== "graph") return await fromNow(t, false);
        // A report or a reply is read wherever Microsoft files it. A cursor from before Junk Email was read starts its junk
        // from now.
        const inbox = await changes(t, cursor.delta_link, limit);
        const junk = cursor.junk_link ? await changes(t, cursor.junk_link, limit, true) :{ messages: [], next: await startOf(t, "junkemail") };
        return { messages: [...inbox.messages, ...junk.messages], cursor: { kind: "graph", delta_link: inbox.next, junk_link: junk.next }, renumbered: false };
      } catch (err) {
        // A delta link Microsoft no longer keeps: start again from now, and say so.
        if (err instanceof ProviderApiError && (err.kind === "not_found" || err.status === 410)) return fromNow(t, true).catch(fail);
        return fail(err);
      }
    },

    async verify() {
      const t = await token();
      let signedIn: string | null;
      try {
        signedIn = await graphMe(t, callOptions());
      } catch (err) {
        return fail(err);
      }
      if (!signedIn) throw new OutreachMailError("setup", OAUTH_REFUSE.noAddress("Microsoft"));
      if (signedIn !== address) throw new OutreachMailError("setup", OAUTH_REFUSE.otherAccount(signedIn, address));
    },
  };
}
