import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";

/** A record or board that doesn't exist and one you can't see look the same. */
export default function NotFound() {
  return (
    <div className="wl-page sx-route-state">
      <EmptyState bare moment="notFound" title="Nothing here" hint="It doesn't exist, or you don't have access to it."
        action={<Link className="fx-btn" href="/">Go home</Link>} />
    </div>
  );
}
