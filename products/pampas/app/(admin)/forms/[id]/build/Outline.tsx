"use client";

import { useEffect, useRef, useState } from "react";
import { ClipboardCopy, ClipboardPaste, Copy, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  type AnimateLayoutChanges,
} from "@dnd-kit/sortable";
import type { Field, FieldType, FormDefinition, Page } from "@codefoxai/pampas-core";
import { Button, IconButton } from "@/packages/brand/react/controls";
import { ConfirmDialog } from "@/packages/brand/react/Dialog";
import { Kbd } from "@/packages/brand/react/Kbd";
import { copyText } from "@/packages/brand/react/copy";
import { Menu, MenuContent, MenuItem, MenuTrigger, Tooltip } from "@/packages/brand/react/Popover";
import { RowActions } from "@/packages/brand/react/RowActions";
import { Input } from "@/components/ui/input";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import {
  addPage,
  duplicateField,
  pasteFields,
  removeField,
  removePage,
  updatePage,
} from "@/lib/builder/commands";
import { findFieldReferences } from "@/lib/builder/refs";
import type { Command, Selection } from "@/lib/builder/types";
import { cn } from "@/lib/cn";
import { DeleteFieldDialog } from "./DeleteFieldDialog";
import { FIELD_ICONS, newId } from "./Palette";

function pageName(page: Page, index: number): string {
  return page.title?.trim() || `Page ${index + 1}`;
}

const disableLayoutAnimation: AnimateLayoutChanges = () => false;

export type OutlineDragItem =
  | { kind: "field"; id: string; fieldType: FieldType; label: string; key: string }
  | { kind: "page"; id: string; label: string };

type ActiveDragKind = OutlineDragItem["kind"] | null;

function pageDndId(pageId: string): string {
  return `page:${pageId}`;
}

function emptyPageDndId(pageId: string): string {
  return `empty:${pageId}`;
}

function sortableStyle(
  transform: { x: number; y: number; scaleX: number; scaleY: number } | null,
  transition: string | undefined,
): React.CSSProperties {
  return {
    transform: transform
      ? `translate3d(${transform.x}px, ${transform.y}px, 0) scaleX(${transform.scaleX}) scaleY(${transform.scaleY})`
      : undefined,
    transition,
  };
}

function moveOutlineFocus(event: React.KeyboardEvent<HTMLButtonElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const section = event.currentTarget.closest("[data-outline]");
  const rows = Array.from(
    section?.querySelectorAll<HTMLButtonElement>("button[data-outline-row]") ?? [],
  );
  if (rows.length === 0) return;

  const current = rows.indexOf(event.currentTarget);
  let next = current;
  if (event.key === "ArrowDown") next = (current + 1) % rows.length;
  if (event.key === "ArrowUp") next = (current - 1 + rows.length) % rows.length;
  if (event.key === "Home") next = 0;
  if (event.key === "End") next = rows.length - 1;
  event.preventDefault();
  rows[next].focus();
}

function SortableField({
  field,
  selected,
  isActiveRow,
  activeDragKind,
  reducedMotion,
  select,
  dispatch,
  requestDelete,
}: {
  field: Field;
  selected: boolean;
  isActiveRow: boolean;
  activeDragKind: ActiveDragKind;
  reducedMotion: boolean;
  select: (selection: Selection) => void;
  dispatch: (command: Command | null) => void;
  requestDelete: (field: Field) => void;
}) {
  const dragItem: OutlineDragItem = {
    kind: "field",
    id: field.id,
    fieldType: field.type,
    label: field.label,
    key: field.key,
  };
  const {
    active,
    attributes,
    isDragging,
    listeners,
    setNodeRef,
    transform,
    transition,
  } = useSortable({
    id: field.id,
    data: { dragItem },
    disabled: activeDragKind === "page",
    animateLayoutChanges: reducedMotion ? disableLayoutAnimation : undefined,
    transition: reducedMotion ? null : undefined,
  });
  const Icon = FIELD_ICONS[field.type];
  const rowRef = useRef<HTMLLIElement | null>(null);
  // Picked on the canvas, the field's row comes into view here too.
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  return (
    <li
      ref={(node) => {
        setNodeRef(node);
        rowRef.current = node;
      }}
      data-sortable-field-id={field.id}
      className={cn("flex items-center gap-1", isDragging && "opacity-50")}
      style={sortableStyle(transform, transition)}
    >
      <Button
        {...attributes}
        {...listeners}
        type="button"
        variant="ghost"
        data-outline-row
        aria-current={selected || undefined}
        tabIndex={isActiveRow ? 0 : -1}
        className={cn(
          "h-auto min-w-0 flex-1 cursor-grab touch-none justify-start gap-2 px-2 py-2 text-left active:cursor-grabbing",
          selected ? "bg-accent-soft" : "hover:bg-[var(--fx-hover)]",
        )}
        onClick={() => select({ kind: "field", fieldId: field.id })}
        onKeyDown={(event) => {
          listeners?.onKeyDown?.(event);
          if (!active) moveOutlineFocus(event);
        }}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-fg">{field.label}</span>
          <span className="block truncate font-mono text-xs text-muted">{field.key}</span>
        </span>
      </Button>
      {/* Delete asks through DeleteFieldDialog, which knows what the field
          is referenced by — so no generic confirm here. */}
      <RowActions
        label={`Actions for ${field.label}`}
        actions={[
          {
            label: "Copy to clipboard",
            icon: <ClipboardCopy aria-hidden="true" className="size-4" />,
            run: () => void copyText(JSON.stringify({ pampasFields: [field] })).then((copied) => (
              copied
                ? toast("Field copied. Paste it from any page's menu.")
                : toastError("Could not copy the field", "The browser did not allow access to the clipboard.")
            )),
          },
          {
            label: "Duplicate",
            icon: <Copy aria-hidden="true" className="size-4" />,
            run: () => {
              dispatch(duplicateField(field.id, newId()));
              toast("Field duplicated.");
            },
          },
          {
            label: "Delete",
            tone: "danger",
            icon: <Trash2 aria-hidden="true" className="size-4" />,
            run: () => requestDelete(field),
          },
        ]}
      />
    </li>
  );
}

function EmptyFieldDropTarget({
  pageId,
  activeDragKind,
  reducedMotion,
}: {
  pageId: string;
  activeDragKind: ActiveDragKind;
  reducedMotion: boolean;
}) {
  const { isOver, setNodeRef, transform, transition } = useSortable({
    id: emptyPageDndId(pageId),
    data: { dragItem: { kind: "empty", pageId } },
    disabled: { draggable: true, droppable: activeDragKind === "page" },
    animateLayoutChanges: reducedMotion ? disableLayoutAnimation : undefined,
    transition: reducedMotion ? null : undefined,
  });

  // An empty page is the first thing a new form shows. It used to render an
  // aria-hidden 8px gap, which told a sighted operator nothing and a screen
  // reader less than nothing: an empty page and a missing one read the same.
  return (
    <li
      ref={setNodeRef}
      data-empty-page-id={pageId}
      className={cn(
        "rounded-md border border-dashed border-border px-2 py-2 text-xs text-muted",
        isOver && "border-solid border-accent bg-accent-soft",
      )}
      style={sortableStyle(transform, transition)}
    >
      No fields yet. Press{" "}
      <Kbd>/</Kbd>{" "}
      to search, or pick a type under Add a field.
    </li>
  );
}

function SortablePage({
  definition,
  page,
  pageIndex,
  fields,
  selection,
  activeRow,
  editingPageId,
  pageTitle,
  activeDragKind,
  reducedMotion,
  setPageTitle,
  setEditingPageId,
  beginPageEdit,
  commitPageEdit,
  select,
  dispatch,
  paste,
  requestDelete,
  requestPageDelete,
}: {
  definition: FormDefinition;
  page: Page;
  pageIndex: number;
  fields: Field[];
  selection: Selection;
  activeRow: string;
  editingPageId: string | null;
  pageTitle: string;
  activeDragKind: ActiveDragKind;
  reducedMotion: boolean;
  setPageTitle: (title: string) => void;
  setEditingPageId: (pageId: string | null) => void;
  beginPageEdit: (page: Page, index: number) => void;
  commitPageEdit: (page: Page) => void;
  select: (selection: Selection) => void;
  dispatch: (command: Command | null) => void;
  paste: (pageId: string, index: number) => void;
  requestDelete: (field: Field) => void;
  requestPageDelete: (page: Page) => void;
}) {
  const label = pageName(page, pageIndex);
  const dragItem: OutlineDragItem = { kind: "page", id: page.id, label };
  const {
    active,
    attributes,
    isDragging,
    listeners,
    setNodeRef,
    transform,
    transition,
  } = useSortable({
    id: pageDndId(page.id),
    data: { dragItem },
    disabled: activeDragKind === "field",
    animateLayoutChanges: reducedMotion ? disableLayoutAnimation : undefined,
    transition: reducedMotion ? null : undefined,
  });
  const pageSelected = selection.kind === "page" && selection.pageId === page.id;
  const fieldIds = fields.map((field) => field.id);
  const sortableFieldIds = fieldIds.length > 0 ? fieldIds : [emptyPageDndId(page.id)];

  return (
    <li
      ref={setNodeRef}
      data-sortable-page-id={page.id}
      className={cn(isDragging && "opacity-50")}
      style={sortableStyle(transform, transition)}
    >
      <section aria-label={label}>
        <div className="flex items-center gap-1">
          {editingPageId === page.id ? (
            <Input
              autoFocus
              spellCheck
              value={pageTitle}
              aria-label={`Page ${pageIndex + 1} title`}
              className="fx-input-sm font-heading font-semibold"
              onChange={(event) => setPageTitle(event.target.value)}
              onBlur={() => commitPageEdit(page)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitPageEdit(page);
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setEditingPageId(null);
                }
              }}
            />
          ) : (
            <Button
              {...attributes}
              {...listeners}
              type="button"
              variant="ghost"
              data-outline-row
              tabIndex={activeRow === `page:${page.id}` ? 0 : -1}
              className={cn(
                "h-auto min-w-0 flex-1 cursor-grab touch-none justify-start px-2 py-1.5 text-left font-heading text-sm font-semibold active:cursor-grabbing",
                pageSelected && "bg-accent-soft",
              )}
              onClick={() => select({ kind: "page", pageId: page.id })}
              onDoubleClick={() => beginPageEdit(page, pageIndex)}
              onKeyDown={(event) => {
                listeners?.onKeyDown?.(event);
                if (!active) moveOutlineFocus(event);
              }}
            >
              <span className="block truncate">{label}</span>
            </Button>
          )}
          <Menu>
            <MenuTrigger asChild>
              <IconButton
                type="button"
                variant="ghost"
                aria-label={`Actions for ${label}`}
              >
                <MoreHorizontal aria-hidden="true" className="size-4" />
              </IconButton>
            </MenuTrigger>
            <MenuContent align="start">
              <MenuItem onSelect={() => beginPageEdit(page, pageIndex)}>
                <Pencil aria-hidden="true" className="mr-2 size-4" />
                Rename page
              </MenuItem>
              <MenuItem onSelect={() => paste(page.id, fields.length)}>
                <ClipboardPaste aria-hidden="true" className="mr-2 size-4" />
                Paste fields
              </MenuItem>
              {definition.pages.length === 1 ? (
                <Tooltip content="Every form needs at least one page.">
                  <MenuItem disabled className="data-[disabled]:pointer-events-auto">
                    <Trash2 aria-hidden="true" className="mr-2 size-4" />
                    Delete page
                  </MenuItem>
                </Tooltip>
              ) : (
                <MenuItem onSelect={() => requestPageDelete(page)}>
                  <Trash2 aria-hidden="true" className="mr-2 size-4" />
                  Delete page
                </MenuItem>
              )}
            </MenuContent>
          </Menu>
        </div>

        <SortableContext
          id={page.id}
          items={sortableFieldIds}
          strategy={verticalListSortingStrategy}
        >
          <ul className="mt-1 space-y-1">
            {fields.length === 0 ? (
              <EmptyFieldDropTarget
                pageId={page.id}
                activeDragKind={activeDragKind}
                reducedMotion={reducedMotion}
              />
            ) : (
              fields.map((field) => (
                <SortableField
                  key={field.id}
                  field={field}
                  selected={selection.kind === "field" && selection.fieldId === field.id}
                  isActiveRow={activeRow === `field:${field.id}`}
                  activeDragKind={activeDragKind}
                  reducedMotion={reducedMotion}
                  select={select}
                  dispatch={dispatch}
                  requestDelete={requestDelete}
                />
              ))
            )}
          </ul>
        </SortableContext>
      </section>
    </li>
  );
}

export function OutlineDragOverlay({ item }: { item: OutlineDragItem }) {
  if (item.kind === "page") {
    return (
      <div className="rounded-md border border-border bg-card px-2 py-1.5 font-heading text-sm font-semibold text-fg shadow-md">
        {item.label}
      </div>
    );
  }

  const Icon = FIELD_ICONS[item.fieldType];
  return (
    <div className="flex items-center gap-2 rounded-md border border-border bg-card px-2 py-2 shadow-md">
      <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-fg">{item.label}</span>
        <span className="block truncate font-mono text-xs text-muted">{item.key}</span>
      </span>
    </div>
  );
}

export function Outline({
  definition,
  selection,
  select,
  dispatch,
  activeDragKind = null,
  reducedMotion = false,
  undoLast,
}: {
  definition: FormDefinition;
  selection: Selection;
  select: (selection: Selection) => void;
  dispatch: (command: Command | null) => void;
  activeDragKind?: ActiveDragKind;
  reducedMotion?: boolean;
  /** Undoes the latest edit if it is still the one named; behind the toast's Undo. */
  undoLast?: (label: string) => void;
}) {
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [pageTitle, setPageTitle] = useState("");
  const [pendingDeleteFieldId, setPendingDeleteFieldId] = useState<string | null>(null);
  const [pendingDeletePageId, setPendingDeletePageId] = useState<string | null>(null);
  const pendingDeletePageIndex = definition.pages.findIndex((page) => page.id === pendingDeletePageId);

  const pendingDeleteField = definition.fields.find(
    (field) => field.id === pendingDeleteFieldId,
  );
  const pendingDeleteRefs = pendingDeleteField
    ? findFieldReferences(definition, pendingDeleteField.id)
    : null;

  const activeRow = selection.kind === "form"
    ? `page:${definition.pages[0].id}`
    : selection.kind === "page"
      ? `page:${selection.pageId}`
      : selection.kind === "field"
        ? `field:${selection.fieldId}`
        : `page:${definition.pages[0].id}`;

  function beginPageEdit(page: Page, index: number) {
    setPageTitle(page.title ?? pageName(page, index));
    setEditingPageId(page.id);
  }

  function commitPageEdit(page: Page) {
    const title = pageTitle.trim();
    if (title !== (page.title ?? "")) {
      dispatch(updatePage(page.id, { title: title || undefined }));
    }
    setEditingPageId(null);
  }

  function requestDelete(field: Field) {
    const refs = findFieldReferences(definition, field.id);
    if (refs.rules.length === 0 && refs.pipes.length === 0 && refs.redirects.length === 0) {
      deleteField(field.id);
      return;
    }
    setPendingDeleteFieldId(field.id);
  }

  function deleteField(fieldId: string) {
    dispatch(removeField(fieldId));
    toast("Field deleted.", undoLast ? {
      action: { label: "Undo", onClick: () => undoLast("Remove field") },
      duration: 8_000,
    } : undefined);
  }

  function requestPageDelete(page: Page) {
    if (!definition.fields.some((field) => field.pageId === page.id)) {
      dispatch(removePage(page.id));
      toast("Page deleted.");
      return;
    }
    setPendingDeletePageId(page.id);
  }

  function paste(pageId: string, index: number) {
    void (async () => {
      try {
        const parsed: unknown = JSON.parse(await navigator.clipboard.readText());
        if (
          !parsed
          || typeof parsed !== "object"
          || Array.isArray(parsed)
          || !Array.isArray((parsed as { pampasFields?: unknown }).pampasFields)
        ) {
          throw new Error("Invalid Pampas clipboard payload");
        }
        const pasted = (parsed as { pampasFields: Field[] }).pampasFields;
        if (pasted.length === 0) throw new Error("Empty Pampas clipboard payload");
        dispatch(pasteFields(pasted, pageId, index, newId));
        toast(pasted.length === 1 ? "Field pasted." : `${pasted.length} fields pasted.`);
      } catch (error) {
        // A refused clipboard read says why; anything else is not a copied field.
        toastError("Nothing to paste", error instanceof DOMException ? error.message : "The clipboard holds no copied fields.");
      }
    })();
  }

  return (
    <>
      <section data-outline>
        {/* The workspace's pane head shows the name; this keeps it in the heading outline. */}
        <h2 id="outline-heading" className="fx-sr-only">
          Outline
        </h2>
        <SortableContext
          id="outline-pages"
          items={definition.pages.map((page) => pageDndId(page.id))}
          strategy={verticalListSortingStrategy}
        >
          <ol className="space-y-3">
            {definition.pages.map((page, pageIndex) => (
              <SortablePage
                key={page.id}
                definition={definition}
                page={page}
                pageIndex={pageIndex}
                fields={definition.fields.filter((field) => field.pageId === page.id)}
                selection={selection}
                activeRow={activeRow}
                editingPageId={editingPageId}
                pageTitle={pageTitle}
                activeDragKind={activeDragKind}
                reducedMotion={reducedMotion}
                setPageTitle={setPageTitle}
                setEditingPageId={setEditingPageId}
                beginPageEdit={beginPageEdit}
                commitPageEdit={commitPageEdit}
                select={select}
                dispatch={dispatch}
                paste={paste}
                requestDelete={requestDelete}
                requestPageDelete={requestPageDelete}
              />
            ))}
          </ol>
        </SortableContext>
        <Button
          type="button"
          variant="ghost"
          className="mt-3 w-full justify-start"
          onClick={() => {
            // the new page is where the next field goes, so it is the one selected
            const pageId = newId();
            dispatch(addPage(pageId));
            select({ kind: "page", pageId });
          }}
        >
          <Plus aria-hidden="true" className="size-4" />
          Add page
        </Button>
      </section>
      <ConfirmDialog
        open={pendingDeletePageIndex >= 0}
        title={`Delete ${pendingDeletePageIndex >= 0 ? pageName(definition.pages[pendingDeletePageIndex], pendingDeletePageIndex) : "page"}?`}
        message={pendingDeletePageIndex === 0
          ? "Its fields move to the next page. Nothing else changes."
          : "Its fields move to the end of the previous page. Nothing else changes."}
        confirmLabel="Delete page"
        onConfirm={() => {
          if (pendingDeletePageId) dispatch(removePage(pendingDeletePageId));
          setPendingDeletePageId(null);
          toast("Page deleted.");
        }}
        onCancel={() => setPendingDeletePageId(null)}
      />
      {pendingDeleteField && pendingDeleteRefs ? (
        <DeleteFieldDialog
          definition={definition}
          field={pendingDeleteField}
          refs={pendingDeleteRefs}
          onConfirm={() => {
            setPendingDeleteFieldId(null);
            deleteField(pendingDeleteField.id);
          }}
          onCancel={() => setPendingDeleteFieldId(null)}
        />
      ) : null}
    </>
  );
}
