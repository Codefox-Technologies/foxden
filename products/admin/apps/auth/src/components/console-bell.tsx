"use client";

import { useRouter } from "next/navigation";
import { SuiteBell } from "@brand/react/SuiteBell";

export function ConsoleBell({ placement }: { placement: "rail" | "bar" }) {
  const router = useRouter();
  const inRail = placement === "rail";
  return (
    <SuiteBell
      source={{ list: "/api/inbox", preferences: "/api/inbox?preferences=1", suite: true, settings: "/profile/notifications" }}
      app="management"
      product="Admin"
      onNavigate={(href) => router.push(href)}
      side={inRail ? "right" : "bottom"}
      align={inRail ? "start" : "end"}
      triggerClassName={inRail ? "fx-rail-icon-btn" : "fx-menu-btn"}
      emptyHint="What needs you in every product lands here, with Admin's own: new people, products that stop answering, refused AI calls."
    />
  );
}
