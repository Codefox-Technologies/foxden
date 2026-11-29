import { notFound, redirect } from "next/navigation";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { getSpace } from "@/lib/spaces/access";
import { spaceSettingsHref, type SpaceSettingsTab } from "@/components/spaces/SpaceSettingsFrame";

/**
 * What every tab of a space's People and settings starts from: its person, and the space if they can read it (missing
 * and unreadable are one 404). Asked by an address the space had before its managers changed it, the tab moves to the
 * address it has now. `manages` is whether they change its settings: its managers, in a space that is not personal and
 * not archived (an archived space is read only until it is restored).
 */
export async function settingsSpace(params: Promise<{ slug: string }>, tab: SpaceSettingsTab) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const { slug } = await params;
  const space = await getSpace(getDb(), viewer, { slug });
  if (!space) notFound();
  if (space.slug !== slug) redirect(spaceSettingsHref(space.slug, tab));
  return { user, viewer, space, manages: space.right === "manage" && space.kind !== "personal", mirrored: space.kind === "mirrored" };
}
