import type { ReactNode } from "react";

/** Optional surfaces a distribution feature can contribute to a meeting. */
export interface MeetingViewExtensionSlots {
  /** Controls rendered alongside the meeting's built-in header actions. */
  headerActions?: ReactNode;
  /** Panes rendered beside the meeting's primary reading canvas. */
  panels?: ReactNode;
}
