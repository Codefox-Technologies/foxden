import type { AreaReviews } from "./index";
import { archiveReview } from "@/components/emails/ArchiveReview";

export const emailsReviews: AreaReviews = {
  archive_entry: archiveReview,
};
