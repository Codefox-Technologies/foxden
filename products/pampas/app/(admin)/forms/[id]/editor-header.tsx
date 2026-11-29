"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { IconButton } from "@/packages/brand/react/controls";
import { HeadBand, SyncState } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Tooltip } from "@/packages/brand/react/Popover";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import type { useDefinitionEditor } from "@/lib/builder/use-definition-editor";

type EditorStore = ReturnType<typeof useDefinitionEditor>;

/*
 * The workspace toolbar the builder and the logic editor share. The top bar
 * already carries the trail and the form's status, so this band is the save
 * state, undo/redo and the screen's own actions. The form's name stays the
 * page's h1 for a screen reader; the trail shows it to everyone else.
 */
export function EditorToolbar({
  title,
  label,
  store,
  maxWidth,
  children,
}: {
  /** The form's name: the page's heading, read but not shown. */
  title: string;
  /** The toolbar's accessible name. */
  label: string;
  store: EditorStore;
  /** The page body's centred width, so the band's content starts on the body's edge (HeadBand's maxWidth). */
  maxWidth?: string;
  /** The screen's actions, at the end of the row; the primary one last. */
  children?: ReactNode;
}) {
  const { undo, redo, undoLabel, redoLabel } = store;
  return (
    <HeadBand composition="workspace" maxWidth={maxWidth}>
      <h1 className="fx-sr-only">{title}</h1>
      <ToolbarBand label={label}>
        <SaveState saveText={store.saveText} />
        <div className="flex items-center gap-1">
          <HistoryButton
            action="Undo"
            disabled={!store.canUndo}
            label={undoLabel ? `Undo ${undoLabel}` : "Nothing to undo"}
            onClick={undo}
          />
          <HistoryButton
            action="Redo"
            disabled={!store.canRedo}
            label={redoLabel ? `Redo ${redoLabel}` : "Nothing to redo"}
            onClick={redo}
          />
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>
      </ToolbarBand>
    </HeadBand>
  );
}

/** The save line as the suite's SyncState: "Saved 11:43" once this visit has saved, "Saving…", or what went wrong. */
function SaveState({ saveText }: { saveText: string }) {
  const [savedAt, setSavedAt] = useState<Date>();
  const wasSaving = useRef(false);
  const tone = saveText === "Saved" ? "saved" : saveText === "Saving…" ? "busy" : "error";
  useEffect(() => {
    if (tone === "saved" && wasSaving.current) setSavedAt(new Date());
    wasSaving.current = tone === "busy";
  }, [tone]);
  return (
    <SyncState tone={tone} at={tone === "saved" ? savedAt : undefined}>
      {tone === "saved" ? undefined : saveText}
    </SyncState>
  );
}

function HistoryButton({
  action,
  disabled,
  label,
  onClick,
}: {
  action: "Undo" | "Redo";
  disabled: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <Tooltip content={label}>
      {/* A disabled button takes no focus, so the span carries the tooltip to the keyboard. */}
      <span tabIndex={disabled ? 0 : undefined} className="inline-flex rounded-md fx-focusable">
        <IconButton type="button" variant="ghost" disabled={disabled} aria-label={action} onClick={onClick}>
          <Icon name={action === "Undo" ? "undo-2" : "redo-2"} />
        </IconButton>
      </span>
    </Tooltip>
  );
}
