import { denHead } from "@/packages/brand/react/ShareCard";
import { shareCard } from "@/packages/brand/react/suite-head";
import type { ShareRow } from "@/lib/shares/share";

/** What Vulpes says about itself on a tab and in a pasted link (packages/brand/react/suite-head.ts). */
export const HEAD = {
  name: "Vulpes Library",
  description: "Everything a company writes and makes, its versions, and the rooms it is shared in.",
};

/**
 * The Vulpes head (packages/brand/assets/den/v9/vulpes.svg, the owner's pick): the tab, home-screen and
 * manifest icons (app/icons), the link card (app/opengraph-image.tsx) and the sidebar's `LibraryMark`
 * (packages/brand/react/Lockup.tsx) all draw this one file.
 */
export const VULPES_MARK = denHead("vulpes", "v9");

/**
 * Whether a link's own title may appear in the card it unfurls into. Only a link anyone may open with no
 * further step: kind `link`, no password, no verification. The card is read by a crawler with no visit, so
 * the share's own settings decide, never this request's cookie. Everything else, a page behind sign-in,
 * an address-bound share, any room link (an invitee's, which is theirs alone, or a join link, which still
 * gates on the address), gets the generic card: no title, no snippet, no organisation.
 */
export function cardMayNamePage(share: Pick<ShareRow, "kind" | "passwordHash" | "verify">): boolean {
  return share.kind === "link" && !share.passwordHash && !share.verify;
}

/** The card for an open link share: its page title when `cardMayNamePage`, the generic card otherwise. */
export function linkShareCard(share: Pick<ShareRow, "kind" | "passwordHash" | "verify">, title: string) {
  return cardMayNamePage(share) ? shareCard(HEAD, { title }) : shareCard(HEAD);
}
