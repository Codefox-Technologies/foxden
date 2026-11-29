import Link from "next/link";
import { getDb } from "@/lib/db/client";
import type { Viewer } from "@/lib/spaces/access";
import { waitingFor } from "@/lib/waiting/read";
import { waitingHref, waitsForYou } from "@/lib/waiting/words";

/**
 * A space's line of what waits for this reader to review there (H10): "3 suggestions and a file to mark wait for you",
 * linked to Waiting for you filtered to the space. Read through lib/waiting/read.ts, so it counts only what this
 * reader may accept, and draws nothing for a reader who may accept nothing here. `part` is one part of the space's
 * scope line; `line` a scope line of its own (the Checks view, under the gardener's).
 */
export async function WaitingLine({ viewer, space, as }: { viewer: Viewer; space: { id: string; slug: string }; as: "part" | "line" }) {
  const w = await waitingFor(getDb(), viewer, { space: space.id, limit: 0 });
  const here = w.spaces[0];
  if (!here) return null;
  const words = (
    <span className="lib-part">
      <Link href={waitingHref(space.slug)}>{waitsForYou(here.counts, here.total)}</Link>
    </span>
  );
  return as === "part" ? words : <p className="lib-scope">{words}</p>;
}
