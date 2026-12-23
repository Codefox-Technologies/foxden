import { getDb } from "@/lib/db/client";
import type { Viewer } from "@/lib/spaces/access";
import { isWatching, watchState } from "@/lib/watches/read";
import { WatchMenu, WatchMenuItems } from "./WatchMenu";

export async function WatchButton({ pageId, viewer, items = false }: { pageId: string; viewer: Viewer; items?: boolean }) {
  const state = await watchState(getDb(), viewer, pageId);
  const through = state.through ? (state.through.kind === "space" ? `its space, ${state.through.name}` : `${state.through.title}, a page above it`) : null;
  const props = { pageId, mode: state.mode, watching: isWatching(state), through: state.mode === "page" || state.mode === "branch" ? null : through };
  return items ? <WatchMenuItems {...props} /> : <WatchMenu {...props} />;
}
