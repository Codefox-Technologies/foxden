"use client";
import { PlaygroundNote } from "@brand/react/PlaygroundNote";
import { playgroundNotetakerLimit } from "@/lib/playground";
import type { PlaygroundClient } from "./Providers";

/**
 * The Foxden playground's standing note (lib/playground.ts), in the shell's
 * rail footer so it is on every screen: what this place is, how long anything
 * here lasts, and how long a notetaker stays. Not dismissible, because both
 * stay true.
 *
 * A note, not a status: it never changes while the page is open, so it is not
 * announced. Collapsed, the rail is a 72px icon column, so the note becomes
 * its icon, with the sentence as its accessible name and tooltip. The link to
 * the other playground apps is left out until its address is known.
 */
export function PlaygroundNotice({ playground, compact = false }: { playground: PlaygroundClient; compact?: boolean }) {
  const detail = playgroundNotetakerLimit(playground);
  return (
    <PlaygroundNote compact={compact} name={`${playground.notice} ${detail}`} detail={detail}>
      {playground.notice}
    </PlaygroundNote>
  );
}
