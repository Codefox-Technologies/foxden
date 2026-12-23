import type { AreaReviews } from "./index";
import { audienceReview, conversionReview } from "@/components/paid/ReviewBody";

export const paidReviews: AreaReviews = {
  ad_audience: audienceReview,
  ad_conversion: conversionReview,
};
