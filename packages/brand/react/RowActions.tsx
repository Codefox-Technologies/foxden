"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { cx } from "./cx";
import { useConfirm } from "./Dialog";
import { useLocale } from "./locale";
import type { ConfirmOptions } from "./overlay";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./Popover";
import { isRedirect, toast, toastError } from "./toast-store";

/**
 * One entry in a row's ⋯ menu.
 *
 * A link (`href`) navigates; anything else `run`s — a server action bound to
 * the row (`archiveDoc.bind(null, id)`) passes straight through from a server
 * component. `confirm` asks first through the suite's `useConfirm()`, so a
 * destructive entry cannot fire from a stray press. A `run` that resolves to
 * `{ error }` — the suite's `ActionState` — is shown as an error toast rather
 * than swallowed; `done` is the toast on success, for an action whose effect
 * is not already visible in the list.
 */
export type RowAction =
  | {
    /** Visible menu action name, also used for failure toast titles. */
    label: string;
    /** Optional glyph preceding the action label. */
    icon?: ReactNode;
    /** Destination for a navigation action. */
    href: string;
    /** Keeps the action visible while preventing activation. */
    disabled?: boolean;
    /** Excludes this action from the menu. */
    hidden?: boolean;
    }
  | {
    /** Visible menu action name, also used for failure toast titles. */
    label: string;
    /** Optional glyph preceding the action label. */
    icon?: ReactNode;
    /** Action to await; a returned object with an error string is surfaced as a failure toast. */
    run: () => unknown;
    /** Confirmation text or options passed to the shared confirmation dialog before running. */
    confirm?: string | ConfirmOptions;
    /** Destructive emphasis, which also places the action last after a separator. */
    tone?: "danger";
    /** Optional success toast after the action resolves without an error. */
    done?: string;
    /** Keeps the action visible while preventing activation. */
    disabled?: boolean;
    /** Excludes this action from the menu. */
    hidden?: boolean;
    };

/**
 * A table row's actions, behind one ⋯ button at the row's end.
 *
 * Archive, Delete and the rest used to be words written into the row itself —
 * a column of red "Delete"s down a list the reader is scanning, each one a
 * live control a slip away from the name beside it. Here the row carries one
 * quiet button; its menu names every action, the destructive ones last and in
 * red, and each of those asks before it acts.
 *
 * Needs `<ConfirmProvider>` above it (every den layout mounts one) and a
 * `<Toaster />` for the error an action returns.
 */
export function RowActions({
  label,
  actions,
  size = "sm",
  className,
}: {
  /** The button's accessible name — "Actions for Q3 contract". */
  label: string;
  /** Row actions; hidden items are omitted and destructive actions are grouped last. */
  actions: readonly RowAction[];
  /** Trigger size register; defaults to sm. */
  size?: "sm" | "xs";
  /** Additional classes on the row's menu trigger. */
  className?: string;
}) {
  const confirm = useConfirm();
  const errors = useLocale().messages.errors;
  const [busy, setBusy] = useState(false);
  const shown = actions.filter((a) => !a.hidden);
  if (shown.length === 0) return null;

  const act = async (action: Extract<RowAction, { run: unknown }>) => {
    if (action.confirm && !(await confirm(action.confirm))) return;
    setBusy(true);
    try {
      const result = await action.run();
      const error = result && typeof result === "object" && "error" in result ? (result as { error?: unknown }).error : undefined;
      if (typeof error === "string" && error) toast(action.label, { tone: "danger", description: error });
      else if (action.done) toast(action.done);
    } catch (error) {
      // An action that answers by going somewhere (Save as template opens the template) has succeeded.
      if (isRedirect(error)) {
        if (action.done) toast(action.done);
      } else toastError(action.label, error, { words: errors });
    } finally {
      setBusy(false);
    }
  };

  // Destructive entries go last, after a rule, whatever order they came in.
  const safe = shown.filter((a) => !("tone" in a && a.tone === "danger"));
  const danger = shown.filter((a) => "tone" in a && a.tone === "danger");

  const item = (a: RowAction) =>
    "href" in a ? (
      <MenuItem key={a.label} asChild disabled={a.disabled}>
        <Link href={a.href}>
          {a.icon ? <span className="fx-menu-icon">{a.icon}</span> : null}
          {a.label}
        </Link>
      </MenuItem>
    ) : (
      <MenuItem key={a.label} tone={a.tone} disabled={a.disabled || busy} onSelect={() => void act(a)}>
        {a.icon ? <span className="fx-menu-icon">{a.icon}</span> : null}
        {a.label}
      </MenuItem>
    );

  return (
    <Menu>
      <MenuTrigger
        className={cx("fx-btn fx-btn-ghost fx-btn-icon", size === "xs" && "fx-btn-xs", "fx-row-actions", className)}
        aria-label={label}
        aria-busy={busy || undefined}
        disabled={busy}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="3.5" cy="8" r="1.25" />
          <circle cx="8" cy="8" r="1.25" />
          <circle cx="12.5" cy="8" r="1.25" />
        </svg>
      </MenuTrigger>
      <MenuContent align="end">
        {safe.map(item)}
        {safe.length && danger.length ? <div role="separator" className="fx-menu-sep" /> : null}
        {danger.map(item)}
      </MenuContent>
    </Menu>
  );
}
