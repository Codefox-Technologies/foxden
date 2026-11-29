import type { ReactNode } from "react";
import { VISIBILITY_ORDER } from "@codefox/shared/access";
import { MirrorReadersGuard } from "@/components/mirror/ReadersGuard";
import { getDb } from "@/lib/db/client";
import { mirrorNewcomers, mirrorView, widenChoiceWords } from "@/lib/mirror/config";
import type { SpaceView, Viewer } from "@/lib/spaces/access";

/**
 * §5.7's choice again, for the two tabs that can let more people read a mirrored space's files (adding someone, a
 * wider rung): wraps a form in what to say before that change. For any other space, and for a reader, the form as it is.
 */
export async function mirrorGuard(viewer: Viewer, space: SpaceView, manages: boolean): Promise<(form: ReactNode) => ReactNode> {
  const mirror = space.kind === "mirrored" && manages ? await mirrorView(getDb(), viewer, space) : null;
  if (!mirror) return (form) => form;
  const rungWords: Partial<Record<string, string>> = {};
  for (const v of VISIBILITY_ORDER) {
    const { count } = v === space.visibility ? { count: 0 } : await mirrorNewcomers(getDb(), viewer, space.id, { visibility: v });
    if (count) rungWords[v] = widenChoiceWords(count, mirror.repository);
  }
  return (form) => (
    <MirrorReadersGuard rungWords={rungWords} addWords={space.visibility === "org" ? null : widenChoiceWords(1, mirror.repository)}>
      {form}
    </MirrorReadersGuard>
  );
}
