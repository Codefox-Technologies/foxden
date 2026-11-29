import { Loading } from "@brand/react/Skeleton";
import { BackLinkSkeleton, PageHeadSkeleton } from "@/components/list-skeleton";
import { CampaignFormSkeleton } from "../form-skeleton";

// Covers `campaigns/[id]/edit`, the only route under this segment: the way
// back, "Edit campaign" with the campaign's name beside it (New's long line
// ran to two rows on a phone, so this head drew 28px taller than Edit's), then
// the same form in outline (Corwin).
export default function EditCampaignLoading() {
  return (
    <Loading>
      <div className="mx-auto w-full max-w-5xl space-y-5">
        <BackLinkSkeleton width={130} />
        <PageHeadSkeleton composition="workspace" title={150} desc={120} />
        <CampaignFormSkeleton />
      </div>
    </Loading>
  );
}
