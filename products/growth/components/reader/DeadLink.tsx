import type { ReaderCompany } from "@/lib/campaigns/reader";
import { DEAD_LINK, type DeadLinkNext } from "@/lib/public/dead-link";
import { ReaderFrame } from "./ReaderFrame";

/** Nothing about the link is read or said, and nothing is asked, so no foot line. */
export function DeadLink({ company, next = "email", embed }: { company: ReaderCompany; next?: DeadLinkNext; embed?: boolean }) {
  return <ReaderFrame company={company} title={DEAD_LINK.title} intro={DEAD_LINK.body(next)} embed={embed} />;
}
