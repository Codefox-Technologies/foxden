import { ImageResponse } from "next/og";
import { getDb } from "@/lib/db/client";
import { roomCard } from "@/lib/rooms/card";
import { roomNotFound } from "@/lib/rooms/http";
import { SHARE_CARD_SIZE } from "@/packages/brand/react/suite-head";
import { RoomCardImage } from "@/components/rooms/RoomCardImage";

/**
 * GET /r/<t>/card: a link preview's picture. No cookie is read: a preview fetcher has none, and the card
 * is the same for everyone. A link with no card is the same 404 as any other address of it. Cached a few
 * minutes at most, so a renamed room or removed link is not shown for long.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const card = await roomCard(getDb(), (await params).token);
  if (!card) return roomNotFound();
  const image = new ImageResponse(<RoomCardImage card={card} />, SHARE_CARD_SIZE);
  image.headers.set("cache-control", "public, max-age=300");
  image.headers.set("x-robots-tag", "noindex");
  return image;
}
