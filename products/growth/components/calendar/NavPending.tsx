"use client";

import { useLinkStatus } from "next/link";

/**
 * While the next period loads it marks the page busy, so the press is answered before the server is
 * (`calendar.css`, `.growth-cal-pending`).
 */
export function NavPending() {
  const { pending } = useLinkStatus();
  return pending ? <span className="growth-cal-pending" aria-hidden="true" /> : null;
}
