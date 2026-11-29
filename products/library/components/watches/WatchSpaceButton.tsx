import { getDb } from "@/lib/db/client";
import type { Viewer } from "@/lib/spaces/access";
import { watchingSpace } from "@/lib/watches/read";
import { WatchSpaceToggle } from "./WatchSpaceToggle";

/**
 * Watch on a space's header (design §9): watching every page in the space, and
 * stopping. Drawn in the header's actions before the space's own.
 */
export async function WatchSpaceButton({ spaceId, viewer }: { spaceId: string; viewer: Viewer }) {
  return <WatchSpaceToggle spaceId={spaceId} on={await watchingSpace(getDb(), viewer, spaceId)} />;
}
