import { denHead } from "@/packages/brand/react/ShareCard";
import { shareCard } from "@/packages/brand/react/suite-head";
import type { ShareRow } from "@/lib/shares/share";

export const HEAD = {
  name: "Vulpes Library",
  description: "Everything a company writes and makes, its versions, and the rooms it is shared in.",
};

/** The app icons, the link card and the sidebar's `LibraryMark` all draw this one file. */
export const VULPES_MARK = denHead("vulpes", "v9");

/**
 * Only a link anyone may open with no further step: kind `link`, no password, no verification. The card is
 * read by a crawler with no visit, so the share's own settings decide, never this request's cookie.
 * Everything else gets the generic card: no title, no snippet, no organisation. A room's card
 * (lib/rooms/card.ts) names the room, never what is in it.
 */
function cardMayNamePage(share: Pick<ShareRow, "kind" | "passwordHash" | "verify">): boolean {
  return share.kind === "link" && !share.passwordHash && !share.verify;
}

export function linkShareCard(share: Pick<ShareRow, "kind" | "passwordHash" | "verify">, title: string) {
  return cardMayNamePage(share) ? shareCard(HEAD, { title }) : shareCard(HEAD);
}
