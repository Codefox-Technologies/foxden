"use client";
import type { ReactNode } from "react";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import "./settings.css";

export function SettingsScreen({
  title,
  description,
  actions,
  managedBy,
  admin,
  children,
}: {
  title: string;
  description: string;
  /** Anything beside the title — a link out, a download. */
  actions?: ReactNode;
  /** What a member is told they cannot do here: "manage staff". */
  managedBy: string;
  admin: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <SectionHead title={title} aside={description} actions={actions} ruled />
      {admin ? (
        children
      ) : (
        <EmptyState
          moment="notFound"
          title="For people who can manage Culpeo"
          hint={`Managers ${managedBy}. Your inboxes are on the inbox screen.`}
        />
      )}
    </>
  );
}
