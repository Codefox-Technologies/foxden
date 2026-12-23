"use client";

import { TriangleAlert } from "lucide-react";
import { SegmentError, type ErrorBoundaryProps } from "@/components/route-states";
import { SettingsPageHeader } from "./components";

/** Next puts this boundary inside `settings/layout.tsx`, so the settings menu survives a page that throws. */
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
