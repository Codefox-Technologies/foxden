"use client";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Sidebar } from "@/components/Sidebar";
import { useAppConfig } from "@/components/settings/config";
import { AUTO_JOIN_RULES, type AutoJoinRule } from "@/lib/types";

/**
 * The rail around a page that is not the workspace itself (Settings, Connect).
 * Opening a meeting, a person or a new meeting from the rail or the palette
 * navigates back to the workspace with that selection applied.
 *
 * `body` is `overflow: hidden` (the workspace is a fixed shell), so the page
 * passed in owns its own scroll container.
 */
export function RailShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const appConfig = useAppConfig();
  const [viewerRule, setViewerRule] = useState<AutoJoinRule | null>(null);
  const [connected, setConnected] = useState(true);

  // Fail closed: an unrecognized rule shows the control as loading rather
  // than guessing, matching the main page's decode.
  useEffect(() => {
    fetch("/api/calendar", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        const body = b as { autoJoinRule?: unknown; connected?: unknown } | null;
        const v = body?.autoJoinRule;
        if (typeof v === "string" && (AUTO_JOIN_RULES as readonly string[]).includes(v)) setViewerRule(v as AutoJoinRule);
        if (typeof body?.connected === "boolean") setConnected(body.connected);
      })
      .catch(() => {});
  }, [pathname]);

  return (
    <div className="fx-shell h-dvh overflow-hidden">
      <Sidebar
        current={null}
        onSelect={(id) => router.push(`/?meeting=${id}`)}
        onNewMeeting={() => router.push("/")}
        onImport={() => router.push("/?import=upload")}
        onOpenPerson={(email) => router.push(`/?person=${encodeURIComponent(email.toLowerCase())}`)}
        viewerRule={viewerRule}
        onViewerRuleChange={setViewerRule}
        calendarConnected={connected}
        bugReports={appConfig?.bugReports === true}
      />
      <div className="fx-shell-main flex h-dvh min-h-0 flex-col">{children}</div>
    </div>
  );
}
