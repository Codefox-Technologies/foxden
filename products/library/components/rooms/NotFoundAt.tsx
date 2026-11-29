"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { frontPageOf } from "@/lib/rooms/not-found-at";

/**
 * Picks what a room's not-found page says by the address asked (lib/rooms/not-found-at.ts): `page` at a page
 * address, `link` anywhere else. Both are drawn by the server; this only chooses, since a not-found page is
 * given no address there.
 */
export function NotFoundAt({ link, page }: { link: ReactNode; page: ReactNode }) {
  return frontPageOf(usePathname()) ? page : link;
}

/** The way back from a page address to its room's front page. */
export function FrontPageLink() {
  const front = frontPageOf(usePathname());
  if (!front) return null;
  return (
    <p>
      <Link className="fx-btn" href={front}>
        Go to the room&apos;s front page
      </Link>
    </p>
  );
}
