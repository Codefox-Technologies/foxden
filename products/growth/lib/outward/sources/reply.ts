import type { OutwardSource } from "../types";

export const replySource: OutwardSource = {
  kind: "reply",
  async waiting(dbx, viewer) {
    const [{ waitingReplies, answerTitle }, { REPLY_COPY }, { mayRelease }, { NETWORKS }] = await Promise.all([
      import("@/lib/listening/replies"),
      import("@/lib/listening/reply-words"),
      import("@/lib/listening/hold"),
      import("@/lib/social/networks"),
    ]);
    const rows = await waitingReplies(dbx);
    if (!rows.length) return [];
    const decide = await mayRelease(dbx, viewer);
    return rows.map(({ reply, mention, post }) => {
      const network = reply.account?.network ?? "bluesky";
      const label = NETWORKS[network]?.label ?? network;
      const words = reply.text.replace(/\s+/g, " ").trim();
      return {
        kind: "reply" as const,
        id: reply.id,
        title: answerTitle(mention, network),
        detail: words.length > 140 ? `${words.slice(0, 139)}…` : words,
        href: `/inbox?open=${mention.id}`,
        asks: "Send it",
        askedBy: reply.askedBy,
        askedAt: reply.askedAt ?? reply.updatedAt,
        askedFor: null,
        note: reply.askNote,
        where: REPLY_COPY.whereWords(label, reply.account?.handle ?? "", post),
        decide,
      };
    });
  },
};
