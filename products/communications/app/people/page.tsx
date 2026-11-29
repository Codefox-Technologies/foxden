import { Suspense } from "react";
import { WorkspaceSkeleton } from "@/components/WorkspaceSkeleton";
import { PeopleWorkspace } from "@/components/PeopleWorkspace";
export const metadata = { title: "People" };
export default function People() {
  return (
    <Suspense fallback={<WorkspaceSkeleton shape="table" />}>
      <PeopleWorkspace />
    </Suspense>
  );
}
