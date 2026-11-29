import { Suspense } from "react";
import { WorkspaceSkeleton } from "@/components/WorkspaceSkeleton";
import { ChannelsWorkspace } from "@/components/channels/ChannelsWorkspace";
export const metadata = { title: "Channels" };
export default function Channels() {
  return (
    <Suspense fallback={<WorkspaceSkeleton shape="table" />}>
      <ChannelsWorkspace />
    </Suspense>
  );
}
