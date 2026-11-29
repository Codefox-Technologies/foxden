"use client";

import { TriangleAlert } from "lucide-react";
import { SegmentError, type ErrorBoundaryProps } from "@/components/route-states";
import { SettingsPageHeader } from "./components";

/**
 * Settings has twenty pages under one layout, and `(crm)/error.tsx` is above
 * that layout: a throw in Integrations or Jobs took the settings nav down with
 * it, so the way out of the page that broke was also gone. This boundary sits
 * under `settings/layout.tsx` — Next instantiates a segment's error boundary
 * inside its own layout — so the nav survives and the next page along is one
 * click away rather than a re-navigation from My Week. It wears a settings
 * screen's own heading beside that nav, where the screen that failed had its
 * name (Corwin), rather than a page title the layout already draws.
 */
export default function SettingsError(props: ErrorBoundaryProps) {
  const title = "This setting could not load";
  return (
    <SegmentError
      {...props}
      scope="settings"
      className=""
      head={<SettingsPageHeader icon={TriangleAlert} title={title} description="The rest of Settings still works." />}
      title={title}
      hint="Pick another page from the list. If this one keeps failing, send this reference to engineering."
      links={[{ href: "/settings", label: "Settings overview" }]}
    />
  );
}
