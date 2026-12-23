"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { WAITING_HREF } from "@/lib/waiting/words";
import { SuiteBell, type SuiteBellSource } from "@/packages/brand/react/SuiteBell";

export function InboxBell({ placement = "bar", waiting = 0, source }: { placement?: "rail" | "bar"; waiting?: number; source: SuiteBellSource }) {
  const router = useRouter();
  const inRail = placement === "rail";
  return (
    <SuiteBell
      source={source}
      app="library"
      product="Vulpes"
      onNavigate={(href) => router.push(href)}
      side={inRail ? "right" : "bottom"}
      align={inRail ? "start" : "end"}
      triggerClassName={`relative ${inRail ? "fx-rail-icon-btn" : "fx-menu-btn"}`}
      emptyHint="Mentions, replies, suggestions, pages shared with you, changes to what you watch and activity in your rooms land here."
      footer={(close) => (
        <Link href={WAITING_HREF} onClick={close}>{waiting ? `Waiting for you (${waiting})` : "Waiting for you"}</Link>
      )}
    />
  );
}
