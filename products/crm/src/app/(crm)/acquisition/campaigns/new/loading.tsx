import { Loading } from "@brand/react/Skeleton";
import { BackLinkSkeleton, PageHeadSkeleton } from "@/components/list-skeleton";
import { CampaignFormSkeleton } from "../form-skeleton";

// The form page's own shape: the way back, the one-line head, then the form
// itself in outline, step by step (Corwin).
export default function NewCampaignLoading() {
  return (
    <Loading>
      <div className="mx-auto w-full max-w-5xl space-y-5">
        <BackLinkSkeleton width={130} />
        <PageHeadSkeleton composition="workspace" title={167} desc={413} />
        <CampaignFormSkeleton />
      </div>
    </Loading>
  );
}
