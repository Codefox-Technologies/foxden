"use client";
import { PlaygroundNote } from "@brand/react/PlaygroundNote";
import { playgroundNotetakerLimit } from "@/lib/playground";
import type { PlaygroundClient } from "./Providers";

/** Not dismissible, because what it says stays true. Not announced, because it never changes. */
export function PlaygroundNotice({ playground, compact = false }: { playground: PlaygroundClient; compact?: boolean }) {
  const detail = playgroundNotetakerLimit(playground);
  return (
    <PlaygroundNote compact={compact} name={`${playground.notice} ${detail}`} detail={detail}>
      {playground.notice}
    </PlaygroundNote>
  );
}
