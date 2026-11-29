import type { ReactNode } from "react";
import type { Metadata } from "next";
import { getDb } from "@/lib/db/client";
import { lookOf } from "@/lib/rooms/look";
import { roomPath } from "@/lib/outsiders/session";
import { loadVisit } from "./load";

type Params = { params: Promise<{ token: string }> };

/**
 * A room's browser tab wears the room's own logo, the one its bar draws (components/rooms/VisitorShell.tsx): the
 * look source's bytes at `/r/<t>/logo`, else the company logo Admin's profile gave (`look.logoUrl`). The outsider
 * layout (../layout.tsx) keeps Vulpes' own icon off; a room with no logo keeps the browser's plain tab. Every step a
 * link reaches (the way in, the room, its items) wears it, as the logo route answers each of them.
 */
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const token = (await params).token;
  const v = await loadVisit(token);
  if (v.step === "gone") return {};
  const look = await lookOf(getDb(), v.room);
  if (look.logo) return { icons: { icon: [{ url: `${roomPath(token)}/logo?v=${look.logo.sha256.slice(0, 12)}`, type: look.logo.type }] } };
  if (look.logoUrl) return { icons: { icon: [{ url: look.logoUrl }] } };
  return {};
}

export default function RoomLayout({ children }: { children: ReactNode }) {
  return children;
}
