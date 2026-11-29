import { Suspense } from "react";
import { WorkspaceSkeleton } from "@/components/WorkspaceSkeleton";
import { InboxWorkspace } from "@/components/InboxWorkspace";
export const metadata = { title: "Inbox" };
export default function Inbox() {
  return (
    // The shape is named rather than left to the default: what this route
    // resolves to is a list of conversations, and a placeholder that is not
    // the shape of what arrives is a layout shift with extra steps.
    <Suspense fallback={<WorkspaceSkeleton shape="list" />}>
      <InboxWorkspace />
    </Suspense>
  );
}
