import type { BreadcrumbItem } from "@/packages/brand/react/Frame";
import type { AreaNav } from "./types";

/** Client-safe: words only. */

function about(pathname: string): string | null {
  if (/^\/reviews\/testimonials\/[^/]+$/.test(pathname)) {
    return "A testimonial: a customer's words, the name they chose and their agreement to their use. Feature the ones your team uses; withdraw one when they ask. Their words never change once agreed.";
  }
  if (pathname.startsWith("/reviews")) {
    return `Reviews: where you ask customers for reviews (Google, Trustpilot, G2, another site, or your own page here), and the testimonials customers agreed you may use. Everyone is asked the same way: a review request is never sent to a segment built from survey answers, or to a tag or a topic given to its people in bulk.`;
  }
  return null;
}

function crumbs(pathname: string): BreadcrumbItem[] | null {
  if (/^\/reviews\/testimonials\/[^/]+$/.test(pathname)) return [{ label: "Reviews", href: "/reviews" }, { label: "Testimonial" }];
  return null;
}

export const feedbackNav: AreaNav = { pages: [{ href: "/reviews", label: "Reviews", icon: "star" }], settings: [], about, crumbs };
