import type { ComponentProps, ReactNode } from "react";
import { HeadBand } from "@/packages/brand/react/Frame";
import { PageHeader } from "@/packages/brand/react/feedback";

/** `children` close the band. Directly inside a `.wl-page`, whose gutters it spans. */
export function PageHead({ overview = false, children, ...head }: Omit<ComponentProps<typeof PageHeader>, "size" | "children"> & { overview?: boolean; children?: ReactNode }) {
  return (
    <HeadBand className="sx-band" composition={overview ? "overview" : "collection"}>
      <PageHeader {...head} size={overview ? "overview" : "default"} />
      {children}
    </HeadBand>
  );
}
