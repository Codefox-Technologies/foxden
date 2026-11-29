import Link from "next/link";
import { hrefWith } from "@codefox/shared/list/params.ts";
import { getDb } from "@/lib/db/client";
import { changedSince } from "@/lib/history/history";
import type { Viewer } from "@/lib/spaces/access";

/** "What changed since I last looked" (§6.4): the comparison from the version the person last saw, when others changed the page since. */
export async function ChangedSince({ viewer, pageId, seen }: { viewer: Viewer; pageId: string; seen: number | null }) {
  const changed = await changedSince(getDb(), viewer, pageId, seen);
  if (!changed) return null;
  const who = changed.by.length > 2 ? `${changed.by.slice(0, 2).join(", ")} and others` : changed.by.join(" and ");
  return (
    <div className="lib-banner" role="status">
      <span>
        {who} changed this page since you last looked: you saw version {changed.from}, and it is at version {changed.to} now.
      </span>
      <Link className="fx-btn fx-btn-sm" href={hrefWith(`/p/${pageId}/history/compare`, { from: changed.from, to: changed.to })}>
        See what changed
      </Link>
    </div>
  );
}
