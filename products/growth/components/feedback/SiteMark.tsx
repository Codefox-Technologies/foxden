import { ProductMark } from "@/packages/brand/react/Lockup";
import { LogoTile } from "@/packages/brand/react/Marks";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import type { SiteKind } from "@/lib/db/schema";

/** Every mark is in a slot of one size, so the names start on one line. */
export function SiteMark({ kind, name = "" }: { kind: SiteKind; name?: string }) {
  return (
    <span className="growth-site-mark">
      {kind === "google" ? (
        <ServiceMark service="google_business" size={20} />
      ) : kind === "trustpilot" ? (
        <ServiceMark service="trustpilot" size={20} />
      ) : kind === "g2" ? (
        <ServiceMark service="g2" size={20} />
      ) : kind === "own_page" ? (
        <ProductMark app="growth" size={20} />
      ) : (
        <LogoTile name={name} size="sm" />
      )}
    </span>
  );
}
