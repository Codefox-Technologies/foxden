import type { AreaReviews } from "./index";
import { postReviews } from "./blog-posts";
import { guideReviews } from "./blog-guides";
import { siteReviews } from "./blog-sites";

export const blogReviews: AreaReviews = { ...postReviews, ...guideReviews, ...siteReviews };
