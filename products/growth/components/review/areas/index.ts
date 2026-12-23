import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import type { RoundAArea, RoundArea, RoundBArea } from "@/lib/areas";
import type { OutwardKind, WaitingItem } from "@/lib/outward/types";
import type { ReviewView } from "../load";
import { blogReviews } from "./blog";
import { listeningReviews } from "./listening";
import { paidReviews } from "./paid";
import { revenueReviews } from "./revenue";
import { emailsReviews } from "./emails";
import { analyticsReviews } from "./analytics";
import { scoringReviews } from "./scoring";
import { outboundReviews } from "./outbound";
import { complianceReviews } from "./compliance";

/** Null when it no longer waits. */
export type AreaReview = (db: Db, user: User, item: WaitingItem) => Promise<ReviewView | null>;
export type AreaReviews = Partial<Record<OutwardKind, AreaReview>>;

/** `../load.tsx` asks here for a kind it does not draw itself. */
export const AREA_REVIEWS: Readonly<Record<RoundArea | Extract<RoundAArea, "emails"> | RoundBArea, AreaReviews>> = {
  listening: listeningReviews,
  revenue: revenueReviews,
  blog: blogReviews,
  paid: paidReviews,
  emails: emailsReviews,
  analytics: analyticsReviews,
  scoring: scoringReviews,
  outbound: outboundReviews,
  compliance: complianceReviews,
};

/** Null when no area draws its kind, or it no longer waits. */
export async function areaReview(db: Db, user: User, item: WaitingItem): Promise<ReviewView | null> {
  for (const reviews of Object.values(AREA_REVIEWS)) {
    const review = reviews[item.kind];
    if (review) return review(db, user, item);
  }
  return null;
}
