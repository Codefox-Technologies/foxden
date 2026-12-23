import type { ReactNode } from "react";
import type { Metadata } from "next";
import { getDb } from "@/lib/db/client";
import { lookOf } from "@/lib/rooms/look";
import { roomPath } from "@/lib/outsiders/session";
import { cardImageUrl, roomCard } from "@/lib/rooms/card";
import { SHARE_CARD_SIZE } from "@/packages/brand/react/suite-head";
import { loadVisit } from "./load";

type Params = { params: Promise<{ token: string }> };

/**
 * The tab wears the room's own logo; a room with none keeps the browser's plain tab, never Vulpes' icon. A
 * pasted link unfurls into the room's card (lib/rooms/card.ts).
 */
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const token = (await params).token;
  const v = await loadVisit(token);
  if (v.step === "gone") return {};
  const db = getDb();
  const [look, card] = await Promise.all([lookOf(db, v.room), roomCard(db, token)]);
  const icons = look.logo
    ? { icons: { icon: [{ url: `${roomPath(token)}/logo?v=${look.logo.sha256.slice(0, 12)}`, type: look.logo.type }] } }
    : look.logoUrl
      ? { icons: { icon: [{ url: look.logoUrl }] } }
      : {};
  if (!card) return icons;
  const images = [{ url: cardImageUrl(card), ...SHARE_CARD_SIZE, alt: card.title }];
  return {
    ...icons,
    openGraph: { type: "website", siteName: "Vulpes Library", title: card.title, description: card.description, url: card.url, images },
    twitter: { card: "summary_large_image", title: card.title, description: card.description, images },
  };
}

export default function RoomLayout({ children }: { children: ReactNode }) {
  return children;
}
