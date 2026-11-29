import { Icon } from "@/packages/brand/react/icons";
import { ShareDocumentsDialog } from "./ShareDocuments";

/**
 * "Share this space", in a space's head (owner: rooms are the way to share a space easily;: by
 * the same short way as any room). It opens Share documents with the space's name and its documents already ticked:
 * untick what should stay in, say who can open it, publish. Documents marked internal or confidential cannot be
 * ticked, and say so. A room that follows the whole space as it changes is made in the room, under Settings.
 */
export function ShareSpace({ spaceId, spaceName, mail }: { spaceId: string; spaceName: string; mail: boolean }) {
  return <ShareDocumentsDialog label="Share this space" icon={<Icon name="share-2" />} primary={false} start={{ from: { id: spaceId, name: spaceName }, all: true, name: spaceName, mail }} />;
}
