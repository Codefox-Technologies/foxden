import { getDb } from "@/lib/db/client";
import type { Viewer } from "@/lib/spaces/access";
import { watchingSpace } from "@/lib/watches/read";
import { WatchSpaceToggle } from "./WatchSpaceToggle";

export async function WatchSpaceButton({ spaceId, viewer }: { spaceId: string; viewer: Viewer }) {
  return <WatchSpaceToggle spaceId={spaceId} on={await watchingSpace(getDb(), viewer, spaceId)} />;
}
