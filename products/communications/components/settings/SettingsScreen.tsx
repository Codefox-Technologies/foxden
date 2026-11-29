"use client";
import type { ReactNode } from "react";
import { Chip } from "@/packages/brand/react/controls";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import "./settings.css";

/**
 * What one tab of Settings puts above its cards: the section head, and the one
 * answer a member gets. The page head, the scope line, the scrolling column
 * and the tab strip are the screen's, drawn once by `SettingsWorkspace` — this
 * was a second `PageHeader`, so every tab drew an h1 under the screen's own.
 *
 * Each screen wrote its own copy of this — the same elements, in the same
 * order, with the same wrapper divs — and they had drifted by a word each. The
 * part worth having in one place is the last of them: a member who opens
 * an administrator's screen used to read one muted line where the content
 * would be, which looked like a page that had failed to load. It is the
 * suite's empty state now, at the moment `notFound` — absent and forbidden
 * read alike in this product wherever a row might not be yours
 * (`KnowledgeWorkspace` answers an administrator-only source the same way).
 */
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
  /** What a member is told they cannot do here: "manage the widget". */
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

/**
 * A card's status word, in the library's `Chip` and its tone vocabulary.
 * Colour is never the only cue, so each tone carries its own glyph — these
 * five words are the thing an operator scans the page for, and three of the
 * six tones differ only in hue.
 */
export type ConnectorTone = "success" | "warning" | "danger" | "quiet";

const GLYPH: Record<ConnectorTone, IconName> = {
  success: "circle-check",
  warning: "warning",
  danger: "alert",
  quiet: "circle-dashed",
};

export function StateChip({ tone, children }: { tone: ConnectorTone; children: ReactNode }) {
  return (
    <Chip size="sm" tone={tone} icon={<Icon name={GLYPH[tone]} size={12} />}>
      {children}
    </Chip>
  );
}
