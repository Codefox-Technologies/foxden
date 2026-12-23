import { createHash } from "node:crypto";
import type { AccountRow } from "@/lib/social/accounts";
import type { ServiceId } from "@/lib/social/services";
import { MESSAGE_INBOXES } from "./inboxes";
import { segment, type Pages } from "./service-pages";
import type { Heard } from "./types";

interface Message {
  id: string;
  direction?: string;
  createdAt?: string;
  created_time?: string;
  accountId?: string;
  conversationId?: string;
  to?: { data?: { username?: string }[] };
}
interface Conversation {
  id: string;
  accountId?: string;
  socialAccountId?: string;
  updatedTime?: string;
  lastMessageAt?: string;
  messages?: { data: Message[] };
  participants?: { data: { id: string; is_me?: boolean }[] };
}

/** Only read lists. Read receipts are separate writes. Never copy a contact, URL or preview from a conversation. */
export async function messages(read: Pages, service: ServiceId, account: AccountRow, accountId: string, since: number, add: (h: Heard) => void) {
  function notify(thread: string, m: Message) {
    const publishedAt = new Date(m.createdAt ?? m.created_time ?? "");
    if (!thread || !m.id || !Number.isFinite(+publishedAt)) throw new Error("Missing message metadata");
    const id = createHash("sha256").update(JSON.stringify([account.id, thread, m.id])).digest("hex");
    add({ kind: "message", accountId: account.id, network: account.network, remoteId: `message:${service}:${id}`, url: MESSAGE_INBOXES[service], publishedAt });
  }
  if (service === "upload_post") {
    const fb = account.network === "facebook";
    const query: Record<string, string> = { platform: account.network, user: String(account.config.profile), messages_limit: "25" };
    if (fb) query.page_id = String(account.config.pageId);
    if (since) query.since = new Date(since).toISOString();
    const handle = String(account.config.platformUserId ?? account.handle).replace(/^@/, "").toLowerCase();
    for await (const c of read<Conversation>("/api/uploadposts/dms/conversations", query, "conversations")) {
      if (fb && !c.participants?.data.some((p) => p.is_me && p.id === query.page_id)) continue;
      for (const m of c.messages?.data ?? []) {
        if (fb ? m.direction === "in" : handle && m.to?.data?.some((p) => p.username?.toLowerCase() === handle)) notify(c.id, m);
      }
    }
    return;
  }
  const z = service === "zernio";
  const path = z ? "/inbox/conversations" : "/v1/conversations";
  const query: Record<string, string> = z ? { accountId } : { social_account_id: accountId };
  for await (const c of read<Conversation>(path, query, "data")) {
    if ((z ? c.accountId : c.socialAccountId) !== accountId || Date.parse(c.updatedTime ?? c.lastMessageAt ?? "") < since) continue;
    const params: Record<string, string> = z ? { accountId, sortOrder: "desc" } : { direction: "inbound" };
    for await (const m of read<Message>(`${path}/${segment(c.id)}/messages`, params, z ? "messages" : "data")) {
      if (m.direction !== (z ? "incoming" : "inbound") || (m.accountId && m.accountId !== accountId) || (m.conversationId && m.conversationId !== c.id)) continue;
      notify(c.id, m);
    }
  }
}
