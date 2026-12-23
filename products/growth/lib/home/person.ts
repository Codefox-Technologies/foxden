import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { listInbox, whoOf } from "@/lib/listening/inbox";
import { listReplies } from "@/lib/outbound/replies";

/**
 * The person who has waited longest for an answer, among what the Inbox holds for this viewer. Something only heard
 * elsewhere is not someone waiting.
 */
export interface WaitingPerson {
  href: string;
  title: string;
  who: string;
  words: string | null;
  since: Date;
}

export async function waitingPerson(dbx: DbOrTx, viewer: User): Promise<WaitingPerson | null> {
  const [inbox, replies] = await Promise.all([
    listInbox(dbx, viewer, { forViewer: true, kinds: ["comment", "message", "addressed", "review"], limit: 20 }),
    listReplies(dbx, {}),
  ]);
  const item = inbox.rows.find((i) => !i.firstAnswerAt && !i.replyWaiting);
  const reply = replies.find((r) => r.message.kind === "reply" && r.message.draft?.state !== "waiting" && (!r.message.assignedTo || r.message.assignedTo === viewer.id));
  const found: WaitingPerson[] = [];
  if (item) {
    const who = whoOf({ authorName: item.author.name, authorHandle: item.author.handle, network: item.network, source: item.source });
    found.push({ href: `/inbox?open=${encodeURIComponent(item.id)}`, title: item.title, who, words: item.words ?? item.heading, since: item.inboxAt ?? item.heardAt });
  }
  if (reply) {
    const who = reply.contactName ?? reply.message.fromAddress ?? "Someone";
    found.push({ href: `/inbox?queue=outreach&open=${encodeURIComponent(reply.message.id)}`, title: `${who} replied to your outreach`, who, words: reply.message.text, since: reply.message.at });
  }
  return found.sort((a, b) => a.since.getTime() - b.since.getTime())[0] ?? null;
}
