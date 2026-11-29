import { Suspense } from "react";
import { WorkspaceSkeleton } from "@/components/WorkspaceSkeleton";
import { KnowledgeWorkspace } from "@/components/knowledge/KnowledgeWorkspace";
export const metadata = { title: "Knowledge" };
export default function Knowledge() {
  return (
    <Suspense fallback={<WorkspaceSkeleton shape="table" />}>
      <KnowledgeWorkspace />
    </Suspense>
  );
}
