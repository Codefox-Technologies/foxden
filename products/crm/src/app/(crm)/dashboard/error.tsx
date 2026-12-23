"use client";

import { SegmentError, type ErrorBoundaryProps } from "@/components/route-states";

export default function DashboardError(props: ErrorBoundaryProps) {
  return (
    <SegmentError
      {...props}
      scope="dashboard"
      title="The dashboard could not be built"
      hint="One of its figures failed, and it draws them together. If this keeps happening, send this reference to engineering."
      links={[
        { href: "/reports", label: "Reports" },
        { href: "/", label: "Overview" },
      ]}
    />
  );
}
