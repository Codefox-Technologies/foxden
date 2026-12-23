import type { User } from "@/lib/auth/session";
import { listCampaigns } from "@/lib/campaigns/campaigns";
import type { DbOrTx } from "@/lib/db/client";
import type { CalendarItem } from "@/lib/outward/types";
import { listPosts } from "@/lib/social/posts";

export const DRAFTS_SHOWN = 4;

/** A colleague's own draft is never shown. */
export async function draftsToFinish(dbx: DbOrTx, viewer: User, limit = DRAFTS_SHOWN): Promise<CalendarItem[]> {
  const [mail, social] = await Promise.all([
    listCampaigns(dbx, { states: ["draft"], limit }),
    listPosts(dbx, viewer, { states: ["draft"], limit: limit * 2 }),
  ]);
  const items: CalendarItem[] = [
    ...mail.rows.map((c) => ({
      kind: "campaign" as const,
      id: c.id,
      title: c.name,
      at: c.updatedAt,
      state: c.state,
      words: c.subject,
      tone: null,
      href: `/campaigns/${c.id}`,
      where: "Email",
      networks: ["email"],
      movable: false,
    })),
    ...social.rows
      .filter((p) => p.whose !== "someone")
      .map((p) => ({
        kind: "post" as const,
        id: p.id,
        title: p.name || p.text.split("\n")[0] || "A post",
        at: p.updatedAt,
        state: p.state,
        words: p.text,
        tone: null,
        href: `/posts/${p.id}`,
        where: "Post",
        networks: [...new Set(p.accounts.map((a) => a.network))],
        movable: false,
      })),
  ];
  return items.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
}
