"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import type { FieldType, FormDefinition } from "@codefoxai/pampas-core";
import { Button } from "@/packages/brand/react/controls";
import { Segmented } from "@/packages/brand/react/Filter";
import { Icon } from "@/packages/brand/react/icons";
import { Workspace, type WorkspacePane } from "@/packages/brand/react/Layouts";
import { Banner } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { Tooltip } from "@/packages/brand/react/Popover";
import { duplicateField, insertField, moveField, movePage } from "@/lib/builder/commands";
import { useDefinitionEditor } from "@/lib/builder/use-definition-editor";
import { isTypingTarget } from "@/packages/brand/react/keys";
import { Outline, OutlineDragOverlay, type OutlineDragItem } from "./Outline";
import { FIELD_DRAG_TYPE, FIELD_NAMES, Palette, newId, targetPageId } from "./Palette";
import { Canvas, canvasDropSlot } from "./Canvas";
import { EditorToolbar } from "../editor-header";
import { LogicView } from "../logic/LogicView";
import { HistoryDrawer } from "./HistoryDrawer";
import { Inspector, IssueSummary } from "./Inspector";
import { PublishDialog } from "./PublishDialog";
import type { RenameForm } from "./inspector/FormInspector";
import { usePendingEdits } from "./inspector/live-text";
import { issuePlace, selectionForIssue } from "./Inspector";
import type {
  DeleteThemePreset,
  InstallFont,
  SaveThemePreset,
} from "./inspector/ThemeInspector";
import type { Selection, ThemePresetOption } from "@/lib/builder/types";

export type BuilderView = "questions" | "logic";

export interface BuilderInitial {
  definition: FormDefinition;
  revision: number;
  status: string;
  keysLocked: boolean;
  publishedVersionNumber: number | null;
  /** Stored retention choice — optional so pure-editor fixtures can omit it. */
  retention?: { responseDays: number | null; fileDays?: number | null } | null;
}


/** What a drag target is called out loud: the field's label, never its id. */
function dragTargetName(data: { current?: Record<string, unknown> } | undefined): string {
  const item = data?.current?.dragItem as OutlineDragItem | { kind: "empty" } | undefined;
  if (!item) return "this position";
  if (item.kind === "empty") return "an empty page";
  if (item.kind === "page") return item.label;
  return item.label.trim() || item.key;
}

const OUTLINE_ANNOUNCEMENTS: Announcements = {
  onDragStart: ({ active }) => `Picked up ${dragTargetName(active.data)}.`,
  onDragOver: ({ active, over }) => (over
    ? `${dragTargetName(active.data)} is over ${dragTargetName(over.data)}.`
    : `${dragTargetName(active.data)} is no longer over a drop position.`),
  onDragEnd: ({ active, over }) => (over
    ? `${dragTargetName(active.data)} was dropped at ${dragTargetName(over.data)}.`
    : `${dragTargetName(active.data)} was dropped.`),
  onDragCancel: ({ active }) => `Moving ${dragTargetName(active.data)} was cancelled.`,
};

const DND_MEASURING = { droppable: { strategy: MeasuringStrategy.Always } } as const;
const outlineKeyboardCoordinates: KeyboardCoordinateGetter = (event, args) => {
  const activeKind = (args.context.active?.data.current?.dragItem as { kind?: unknown } | undefined)
    ?.kind;
  if (activeKind !== "field" && activeKind !== "page") {
    return sortableKeyboardCoordinates(event, args);
  }

  const allowedKinds = activeKind === "page" ? new Set(["page"]) : new Set(["field", "empty"]);
  const enabled = args.context.droppableContainers.getEnabled().filter((container) => {
    const kind = (container.data.current?.dragItem as { kind?: unknown } | undefined)?.kind;
    return typeof kind === "string" && allowedKinds.has(kind);
  });
  const enabledIds = new Set(enabled.map((container) => container.id));
  const droppableContainers = {
    getEnabled: () => enabled,
    get: (id: Parameters<typeof args.context.droppableContainers.get>[0]) =>
      id != null && enabledIds.has(id) ? args.context.droppableContainers.get(id) : undefined,
  } as typeof args.context.droppableContainers;

  return sortableKeyboardCoordinates(event, {
    ...args,
    context: { ...args.context, droppableContainers },
  });
};

const unavailableRename: RenameForm = async () => ({
  error: "Form renaming is unavailable.",
});
const unavailableSavePreset: SaveThemePreset = async () => ({
  error: "Theme presets are unavailable.",
});
const unavailableDeletePreset: DeleteThemePreset = async () => ({
  error: "Theme presets are unavailable.",
});

function usePrefersReducedMotion(): boolean {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  return reducedMotion;
}

function dragItemFrom(event: DragStartEvent | DragEndEvent): OutlineDragItem | null {
  const item = event.active.data.current?.dragItem as OutlineDragItem | undefined;
  return item?.kind === "field" || item?.kind === "page" ? item : null;
}

function PreviewButton({
  disabled,
  loading,
  onClick,
}: {
  disabled: boolean;
  loading: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip content={disabled ? "Wait for your changes to finish saving" : "Preview as respondent. Answers are not saved."}>
      <span tabIndex={disabled ? 0 : undefined} className="inline-flex rounded-md fx-focusable">
        <Button type="button" disabled={disabled || loading} onClick={onClick}>
          <Icon name="eye" />
          Preview
        </Button>
      </span>
    </Tooltip>
  );
}

export function Builder({
  formId,
  formName,
  initial,
  renameForm = unavailableRename,
  themePresets: initialThemePresets = [],
  installedFamilies: initialFamilies = [],
  fontCatalog = [],
  installFont,
  savePreset = unavailableSavePreset,
  deletePreset = unavailableDeletePreset,
  initialView = "questions",
  initialHistory = false,
}: {
  formId: string;
  formName?: string;
  initial: BuilderInitial;
  renameForm?: RenameForm;
  themePresets?: ThemePresetOption[];
  installedFamilies?: string[];
  /** The fonts this person may add to the server; empty for someone who does not manage Pampas. */
  fontCatalog?: { id: string; family: string }[];
  installFont: InstallFont;
  savePreset?: SaveThemePreset;
  deletePreset?: DeleteThemePreset;
  /** The view and the drawer the address asks for (`?view=logic`, `?history=1`). */
  initialView?: BuilderView;
  initialHistory?: boolean;
}) {
  const [installedFamilies, setInstalledFamilies] = useState(initialFamilies);
  const store = useDefinitionEditor(formId, initial);
  const reducedMotion = usePrefersReducedMotion();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: outlineKeyboardCoordinates }),
  );
  const [snapshot, setSnapshot] = useState(initial);
  const [displayFormName, setDisplayFormName] = useState(formName ?? "Form builder");
  const [activeDrag, setActiveDrag] = useState<OutlineDragItem | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [themePresets, setThemePresets] = useState(initialThemePresets);
  const [view, setView] = useState(initialView);
  const [historyOpen, setHistoryOpen] = useState(initialHistory);
  // Stacked, the workspace shows one pane at a time; side by side this changes nothing.
  const [pane, setPane] = useState<WorkspacePane>("canvas");
  const dev = process.env.NODE_ENV === "development";
  const { dispatch } = store;
  // Picking something in the outline, canvas or palette means "edit this", so
  // where only one pane shows, the inspector comes forward. Side by side all
  // three show and nothing moves.
  const selectAndInspect = (selection: Selection) => {
    showView("questions");
    store.select(selection);
    setPane("end");
  };
  // The address follows the view, so a reload and a pasted link keep it, without asking the server again.
  function showView(next: BuilderView) {
    setView(next);
    window.history.replaceState(null, "", next === "logic" ? "?view=logic" : window.location.pathname);
  }
  const hasConflict = store.conflictRevision !== null;
  const pendingEdits = usePendingEdits();
  // The save line: a conflict stops the spinner, and a word still being typed is not saved yet.
  const toolbarStore = hasConflict
    ? { ...store, saveText: "Not saved: changed elsewhere" }
    : pendingEdits && store.saveText === "Saved" ? { ...store, saveText: "Saving…" } : store;
  const storeRef = useRef(store);
  storeRef.current = store;
  // The toast's Undo: only while that edit is still the latest one, so it never undoes something else.
  const undoLast = (label: string) => {
    if (storeRef.current.undoLabel === label) storeRef.current.undo();
    else toast("That change can no longer be undone from here. Use the Undo button above.");
  };
  const firstIssuePath = Object.keys(store.issuesByPath)[0];

  function handleDragStart(event: DragStartEvent) {
    setActiveDrag(dragItemFrom(event));
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveDrag(null);
    if (!event.over || event.active.id === event.over.id) return;

    const item = dragItemFrom(event);
    const sortable = event.over.data.current?.sortable as
      | { containerId?: unknown; index?: unknown }
      | undefined;
    if (!item || typeof sortable?.index !== "number") return;

    if (item.kind === "page") {
      const overItem = event.over.data.current?.dragItem as OutlineDragItem | undefined;
      if (overItem?.kind !== "page") return;
      dispatch(movePage(item.id, sortable.index));
      return;
    }

    if (typeof sortable.containerId !== "string") return;
    const targetPageId = sortable.containerId;
    if (!store.def.pages.some((page) => page.id === targetPageId)) return;
    dispatch(moveField(item.id, targetPageId, sortable.index));
  }

  async function openPreview() {
    if (previewing) return;
    setPreviewing(true);
    try {
      const response = await fetch(`/api/admin/forms/${formId}/preview-draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw response;
      const result = await response.json() as { url?: unknown };
      if (typeof result.url !== "string") throw new Error("The server did not return a preview link.");
      window.open(result.url, "_blank", "noopener,noreferrer");
    } catch (error) {
      toastError("Could not open the respondent preview", error);
    } finally {
      setPreviewing(false);
    }
  }

  // ⌘D duplicates the selected field, unless something is being typed.
  useEffect(() => {
    if (view !== "questions") return;
    function handleKeyDown(event: KeyboardEvent) {
      if (isTypingTarget(event.target)) return;
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "d" || store.selection.kind !== "field") return;
      event.preventDefault();
      const fieldId = newId();
      dispatch(duplicateField(store.selection.fieldId, fieldId));
      store.select({ kind: "field", fieldId });
      toast("Field duplicated.");
    }
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [dispatch, store.select, store.selection, view]);

  // A field type dragged from the palette lands where it is dropped: before or after the
  // question under the pointer, or at the end of the page shown (canvasDropSlot).
  function dropField(event: DragEvent<HTMLDivElement>) {
    const type = event.dataTransfer.getData(FIELD_DRAG_TYPE) as FieldType;
    if (!FIELD_NAMES[type]) return;
    event.preventDefault();
    const slot = canvasDropSlot(store.def, event.target, event.clientY);
    const pageId = slot?.pageId ?? targetPageId(store.def, store.selection);
    const index = slot?.index ?? store.def.fields.filter((field) => field.pageId === pageId).length;
    const fieldId = newId();
    dispatch(insertField(type, pageId, index, fieldId));
    selectAndInspect({ kind: "field", fieldId });
  }

  return (
    <>
      <section className="flex min-h-[calc(100dvh-3.5rem-var(--pf-pagebar-h))] flex-col min-[900px]:h-[calc(100dvh-var(--pf-pagebar-h))] min-[900px]:min-h-0 min-[900px]:overflow-y-auto">
        <EditorToolbar title={displayFormName} label="Builder" store={toolbarStore}>
          <Segmented
            label="View"
            size="sm"
            value={view}
            onValueChange={(next) => showView(next as BuilderView)}
            options={[
              { value: "questions", label: "Questions" },
              { value: "logic", label: "Logic", hint: store.def.logic.length || undefined },
            ]}
          />
          <Button type="button" variant="ghost" onClick={() => setHistoryOpen(true)}>
            <Icon name="history" />
            History
          </Button>
          <PreviewButton
            // The preview renders the saved working definition, so it waits for the save like Publish does.
            disabled={store.saveState !== "saved" || hasConflict || pendingEdits}
            loading={previewing}
            onClick={() => void openPreview()}
          />
          <PublishDialog
            formId={formId}
            definition={store.def}
            retention={snapshot.retention ?? null}
            currentVersion={snapshot.publishedVersionNumber}
            disabled={store.saveState !== "saved" || hasConflict || pendingEdits}
            select={selectAndInspect}
            onPublished={(number) => setSnapshot((current) => ({
              ...current,
              status: "published",
              publishedVersionNumber: number,
            }))}
            onSnapshot={(next) => {
              setSnapshot(next);
              store.setKeysLocked(next.keysLocked);
            }}
          />
        </EditorToolbar>

        {hasConflict ? (
          <Banner
            tone="danger"
            live="assertive"
            title="This form changed elsewhere. Reload to continue."
            action={<Button type="button" variant="danger" size="sm" onClick={store.reload}>Reload</Button>}
          />
        ) : store.saveState === "error" ? (
          <Banner
            tone="danger"
            live="assertive"
            title={firstIssuePath
              ? `Your latest changes are not saved yet. Fix the problem in ${issuePlace(firstIssuePath, store.def)} and they save on their own.`
              : "Your latest changes are not saved yet. Fix the problem shown in the inspector and they save on their own."}
            action={firstIssuePath ? (
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => selectAndInspect(selectionForIssue(firstIssuePath, store.def))}
              >
                Show the problem
              </Button>
            ) : undefined}
          />
        ) : null}

        {view === "logic" ? (
          <LogicView def={store.def} issuesByPath={store.issuesByPath} dispatch={dispatch} />
        ) : <Workspace
          fill
          className="min-h-0 flex-1 p-4"
          startLabel="Outline"
          canvasLabel="Form canvas"
          endLabel="Inspector"
          startIcon={<Icon name="layout-list" />}
          endIcon={<Icon name="sliders-horizontal" />}
          endActions={<IssueSummary def={store.def} issuesByPath={store.issuesByPath} select={store.select} />}
          pane={pane}
          onPaneChange={setPane}
          start={
            /* The scroller's -m-1 p-1 gives the focus ring room at its edges, where overflow would clip it. */
            <div className="flex h-full flex-col gap-3">
              <div className="-m-1 min-h-32 flex-1 overflow-y-auto p-1">
                <DndContext
                  id="builder-outline"
                  accessibility={{ announcements: OUTLINE_ANNOUNCEMENTS }}
                  sensors={sensors}
                  measuring={reducedMotion ? undefined : DND_MEASURING}
                  onDragStart={handleDragStart}
                  onDragCancel={() => setActiveDrag(null)}
                  onDragEnd={handleDragEnd}
                >
                  <Outline
                    definition={store.def}
                    selection={store.selection}
                    select={selectAndInspect}
                    dispatch={dispatch}
                    activeDragKind={activeDrag?.kind ?? null}
                    reducedMotion={reducedMotion}
                    undoLast={undoLast}
                  />
                  <DragOverlay
                    dropAnimation={reducedMotion ? null : undefined}
                    transition={reducedMotion ? "none" : undefined}
                  >
                    {activeDrag ? <OutlineDragOverlay item={activeDrag} /> : null}
                  </DragOverlay>
                </DndContext>
              </div>
              {/* Bounded at every side-by-side width (it was only from lg up, so between
                  900 and 1024px the palette took the whole column and squeezed the outline). */}
              <div className="max-h-[40%] min-h-0 shrink-0 overflow-y-auto border-t border-border pt-3">
                <Palette
                  definition={store.def}
                  selection={store.selection}
                  select={selectAndInspect}
                  dispatch={dispatch}
                />
              </div>
            </div>
          }
          canvas={
            <div
              className="min-h-full"
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes(FIELD_DRAG_TYPE)) event.preventDefault();
              }}
              onDrop={dropField}
            >
              <Canvas def={store.def} selection={store.selection} select={selectAndInspect} dispatch={dispatch} />
            </div>
          }
          end={
            <Inspector
              def={store.def}
              selection={store.selection}
              dispatch={dispatch}
              select={store.select}
              keysLocked={store.keysLocked}
              issuesByPath={store.issuesByPath}
              formId={formId}
              formName={displayFormName}
              renameForm={renameForm}
              onRenamed={setDisplayFormName}
              customPresets={themePresets}
              installedFamilies={installedFamilies}
              moreFonts={fontCatalog.filter((font) => !installedFamilies.includes(font.family))}
              installFont={installFont}
              onFontInstalled={(family) => setInstalledFamilies((current) => [...current, family].sort())}
              cssReport={store.cssReport}
              savePreset={savePreset}
              deletePreset={deletePreset}
              onPresetSaved={(preset) => setThemePresets((current) => [
                ...current.filter((item) => item.id !== preset.id),
                preset,
              ])}
              onPresetDeleted={(id) => setThemePresets((current) => (
                current.filter((preset) => preset.id !== id)
              ))}
              dev={dev}
            />
          }
        />}
      </section>
      <HistoryDrawer
        formId={formId}
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        // The restored draft is the server's: the editor starts again from it.
        onRestored={() => window.location.replace(window.location.pathname)}
        disabled={store.saveState !== "saved" || pendingEdits}
      />
    </>
  );
}
