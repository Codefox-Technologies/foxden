import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";

/**
 * Inside the portal, anything a client can't see (another account's record, one not shared, a
 * random id) is this same page with the same 404: nothing in it says which.
 */
export default function PortalNotFound() {
  return (
    <div className="px-card px-card-pad" style={{ maxWidth: 640, margin: "24px auto" }}>
      <EmptyState bare moment="notFound" title="This isn't here" hint="It may have moved, or it isn't shared with you."
        action={<Link className="fx-btn fx-btn-primary" href="/portal">Back to your portal</Link>} />
    </div>
  );
}
