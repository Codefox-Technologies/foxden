import { Icon } from "@/packages/brand/react/icons";
import { ShareDocumentsDialog } from "./ShareDocuments";

/**
 * Share documents with the space's documents already ticked. Ones marked internal or confidential cannot
 * be ticked, and say so. A room that follows the whole space as it changes is made in the room, under
 * Settings.
 */
export function ShareSpace({ spaceId, spaceName, mail }: { spaceId: string; spaceName: string; mail: boolean }) {
  return <ShareDocumentsDialog label="Share this space" icon={<Icon name="share-2" />} primary={false} start={{ from: { id: spaceId, name: spaceName }, all: true, name: spaceName, mail }} />;
}
