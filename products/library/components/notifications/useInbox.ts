"use client";

import { useNotificationFeed } from "@/packages/brand/react/use-notification-feed";
import type { InboxEntry } from "@/lib/notifications/inbox";
import { INBOX_POLL_MS as POLL_MS } from "@/lib/notifications/words";

/** The feed's rows off the wire: `{ entries }`, as Library's API says it. */
function rowsOf(body: unknown): InboxEntry[] {
  return (body as { entries: InboxEntry[] }).entries;
}

/**
 * The inbox as the browser holds it (design §9), once per page however many bells and panels show it:
 * the suite's feed wiring (`packages/brand/react/use-notification-feed.ts`) over Library's rows, loaded
 * from /api/notifications and polled (every 30 s, hidden tab included), every change optimistic, the reload
 * after it making the server the truth again. Opening the panel marks nothing read.
 *
 * It keeps polling while the tab is hidden (no `whileVisible`): the bell's `desktop` notices (`InboxBell`) diff the
 * rows this feed loads and fire only while the tab is hidden, so a feed that slept there would never announce a row.
 */
export function useInbox() {
  return useNotificationFeed<InboxEntry>({
    list: "/api/notifications",
    pollMs: POLL_MS,
    rows: rowsOf,
  });
}
