"use client";

import { ArtifactFrame } from "@/components/artifacts/ArtifactFrame";
import type { FrameAnswer } from "@/components/artifacts/actions";
import { emitRoom, ROOM_ACTIVE, ROOM_SECTION, type RoomActiveDetail, type RoomSectionDetail } from "./events";

/**
 * An artifact in a room: WS3's sandboxed frame, for the room audience, with the reader's fields passed in
 * as it opens, and each section's visibility and the reader's input inside the frame told to the page (./events.ts).
 */
export function RoomArtifact({ item, title, guard, mint, report, reader }: { item: string; title: string; guard: string; mint: () => Promise<FrameAnswer>; report: (token: string) => Promise<void>; reader: Record<string, string> }) {
  // A field nobody gave (a reader with no company, someone previewing with no name) is not handed in, so the page keeps its own words there.
  const known = Object.fromEntries(Object.entries(reader).filter(([, value]) => value));
  return <ArtifactFrame title={title} guard={guard} mint={mint} report={report} reader={known} onSection={(section, visible) => emitRoom<RoomSectionDetail>(ROOM_SECTION, { item, section, visible })} onActive={() => emitRoom<RoomActiveDetail>(ROOM_ACTIVE, { item })} />;
}
