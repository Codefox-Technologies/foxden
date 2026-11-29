"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { NotificationBell } from "@/packages/brand/react/Notifications";
import { toItem, useInboxSettings } from "@/components/notifications/InboxPanel";
import { useInbox } from "@/components/notifications/useInbox";

/**
 * The inbox's bell (design §9): the suite's `NotificationBell` over Library's feed (`useInbox`, a supplied feed), in the
 * rail's head from 900px up (`rail`) and on the phone's top bar below it (`bar`), never in the page's top bar. What stays
 * here is how a row reads (`toItem`), where it goes, the panel's links to /inbox, the settings modal's choices over
 * /api/notifications/email and its link to Settings, and the browser's own toast for a row that arrives while the tab is
 * hidden (the bell's `desktop`, which `useInbox` no longer wires itself). Waiting for you is one list, the Inbox's: the
 * bell links to it with the count the rail's Inbox shows (`waiting`), rather than keeping a tab of notices of its own
 * that counted something else.
 */
export function InboxBell({ placement = "bar", waiting = 0 }: { placement?: "rail" | "bar"; waiting?: number }) {
  const router = useRouter();
  const inRail = placement === "rail";
  const feed = useInbox();
  // No `onNavigate`: the settings modal's link to the page is a plain link (the shell outlives a client route change, so a routed one would leave the modal open).
  const email = { ...useInboxSettings(), onNavigate: undefined };
  return (
    <NotificationBell
      feed={feed}
      toItem={toItem}
      onOpen={(n) => router.push(n.href)}
      side={inRail ? "right" : "bottom"}
      align={inRail ? "start" : "end"}
      triggerClassName={`relative ${inRail ? "fx-rail-icon-btn" : "fx-menu-btn"}`}
      emptyHint="Mentions, replies, suggestions, pages shared with you, changes to what you watch and activity in your rooms land here."
      email={email}
      footer={(close) => (
        <>
          <Link href="/inbox" onClick={close}>See everything</Link>
          <Link href="/inbox?view=waiting" onClick={close}>{waiting ? `Waiting for you (${waiting})` : "Waiting for you"}</Link>
        </>
      )}
      desktop={{
        toNotice: (row) => ({ title: row.title, body: row.body ?? undefined, tag: `library-${row.id}` }),
        onOpen: (row) => router.push(row.href),
      }}
    />
  );
}
