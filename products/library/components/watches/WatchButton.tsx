import { getDb } from "@/lib/db/client";
import type { Viewer } from "@/lib/spaces/access";
import { isWatching, watchState } from "@/lib/watches/read";
import { WatchMenu, WatchMenuItems } from "./WatchMenu";

/**
 * Watch on a page's head (design §9): watching it, or it and everything inside it,
 * and stopping. Drawn in the head's actions, before the star, with no wrapper of its own (the page view
 * passes it as `watch`). On a phone it stays beside "More actions", where the star folds away: one small
 * eye, a thumb's size.
 */
export async function WatchButton({ pageId, viewer, items = false }: { pageId: string; viewer: Viewer; /** Its choices as items of the phone's "More actions", not a button of its own. */ items?: boolean }) {
  const state = await watchState(getDb(), viewer, pageId);
  const through = state.through ? (state.through.kind === "space" ? `its space, ${state.through.name}` : `${state.through.title}, a page above it`) : null;
  const props = { pageId, mode: state.mode, watching: isWatching(state), through: state.mode === "page" || state.mode === "branch" ? null : through };
  return items ? <WatchMenuItems {...props} /> : <WatchMenu {...props} />;
}
