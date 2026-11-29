"use client";

import { Fragment, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Plus } from "lucide-react";
import type { Field, FieldType, FormDefinition } from "@codefoxai/pampas-core";
import { Form } from "@codefoxai/pampas-react";
import "@codefoxai/pampas-react/styles.css";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/packages/brand/react/Popover";
import { insertField, updateField } from "@/lib/builder/commands";
import type { Command, Selection } from "@/lib/builder/types";
import { useLiveText } from "./inspector/live-text";
import { FIELD_GROUPS, FIELD_ICONS, FIELD_NAMES, newId } from "./Palette";

function selectedPageIndex(def: FormDefinition, selection: Selection): number {
  const pageId = selection.kind === "page"
    ? selection.pageId
    : selection.kind === "field"
      ? def.fields.find((field) => field.id === selection.fieldId)?.pageId
      : undefined;
  const index = pageId ? def.pages.findIndex((page) => page.id === pageId) : -1;
  return index >= 0 ? index : 0;
}

function pageFieldIds(def: FormDefinition, pageId: string): string[] {
  return def.fields.filter((field) => field.pageId === pageId).map((field) => field.id);
}

/** The question's caption as the form draws it: a field label, or a statement or section title. */
const LABEL_SELECTOR = ":scope > .pf-label, .pf-statement-title, .pf-section";

export interface CanvasSlot {
  pageId: string;
  index: number;
}

/**
 * Where a palette item dropped on the canvas goes: the "+" gap it landed on, else
 * before or after the question under the pointer (by which half it is in), else
 * the end of the page shown. Null off the canvas, or over a welcome or thank-you screen.
 */
export function canvasDropSlot(
  def: FormDefinition,
  target: EventTarget | null,
  clientY: number,
): CanvasSlot | null {
  if (!(target instanceof Element)) return null;
  const gap = target.closest<HTMLElement>("[data-canvas-gap]");
  if (gap?.dataset.pageId && gap.dataset.index) {
    return { pageId: gap.dataset.pageId, index: Number(gap.dataset.index) };
  }
  // the label button sits over the selected question, outside the form's own markup
  const overId = target.closest<HTMLElement>("[data-canvas-over-field]")?.dataset.canvasOverField;
  const fieldElement = overId
    ? target.closest("[data-canvas-preview]")?.querySelector(`[data-field-id="${CSS.escape(overId)}"]`)
    : target.closest("[data-field-id]");
  const field = fieldElement instanceof HTMLElement
    ? def.fields.find((item) => item.id === fieldElement.dataset.fieldId)
    : undefined;
  if (fieldElement && field) {
    const rect = fieldElement.getBoundingClientRect();
    const index = pageFieldIds(def, field.pageId).indexOf(field.id);
    return { pageId: field.pageId, index: clientY > rect.top + rect.height / 2 ? index + 1 : index };
  }
  const pageId = target.closest<HTMLElement>("[data-canvas-page-id]")?.dataset.canvasPageId;
  if (pageId && def.pages.some((page) => page.id === pageId)) {
    return { pageId, index: pageFieldIds(def, pageId).length };
  }
  return null;
}

interface Gap extends CanvasSlot {
  top: number;
}
interface LabelBox {
  top: number;
  left: number;
  width: number;
  height: number;
  font: CSSProperties;
}
interface Layout {
  gaps: Gap[];
  label: LabelBox | null;
}

/** Where the "+" gaps and the label editor go, measured off the form as it rendered. */
function measure(host: HTMLElement, def: FormDefinition, selectedFieldId: string | null): Layout {
  const origin = host.getBoundingClientRect();
  const shown = Array.from(host.querySelectorAll<HTMLElement>("[data-field-id]"))
    .map((element) => ({ element, field: def.fields.find((field) => field.id === element.dataset.fieldId) }))
    .filter((item): item is { element: HTMLElement; field: Field } => item.field !== undefined);
  // each gap is "after this question": midway to the next one, or just under the last; plus one above the first
  const first = shown[0];
  const lead: Gap[] = first
    ? [{ pageId: first.field.pageId, index: 0, top: first.element.getBoundingClientRect().top - origin.top - 8 }]
    : [];
  const after = shown.map(({ element, field }, index) => {
    const rect = element.getBoundingClientRect();
    const next = shown[index + 1]?.element.getBoundingClientRect();
    return {
      pageId: field.pageId,
      index: pageFieldIds(def, field.pageId).indexOf(field.id) + 1,
      top: (next ? (rect.bottom + next.top) / 2 : rect.bottom + 12) - origin.top,
    };
  });
  const gaps = [...lead, ...after];
  const labelElement = shown
    .find((item) => item.field.id === selectedFieldId)
    ?.element.querySelector<HTMLElement>(LABEL_SELECTOR);
  let label: LabelBox | null = null;
  if (labelElement) {
    const rect = labelElement.getBoundingClientRect();
    const style = getComputedStyle(labelElement);
    label = {
      top: rect.top - origin.top,
      left: rect.left - origin.left,
      width: rect.width,
      height: rect.height,
      font: {
        font: style.font,
        color: style.color,
        letterSpacing: style.letterSpacing,
        textTransform: style.textTransform as CSSProperties["textTransform"],
      },
    };
  }
  return { gaps, label };
}

function AddQuestionMenu({
  name,
  onPick,
  className,
}: {
  name: string;
  onPick: (type: FieldType) => void;
  className?: string;
}) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button
          type="button"
          size="xs"
          aria-label={name}
          className={className}
          leading={<Plus aria-hidden="true" className="size-3.5" />}
        >
          Add question
        </Button>
      </MenuTrigger>
      <MenuContent className="max-h-80 overflow-y-auto">
        {FIELD_GROUPS.map((group) => (
          <Fragment key={group.name}>
            <MenuLabel>{group.name}</MenuLabel>
            {group.types.map((type) => {
              const TypeIcon = FIELD_ICONS[type];
              return (
                <MenuItem key={type} onSelect={() => onPick(type)}>
                  <TypeIcon aria-hidden="true" className="mr-2 size-4" />
                  {FIELD_NAMES[type]}
                </MenuItem>
              );
            })}
          </Fragment>
        ))}
      </MenuContent>
    </Menu>
  );
}

/** The selected question's label, edited where it is drawn. Same live text as the inspector. */
function LabelEditor({
  field,
  box,
  dispatch,
  onDone,
}: {
  field: Field;
  box: LabelBox;
  dispatch: (command: Command | null) => void;
  onDone: (byKeyboard: boolean) => void;
}) {
  const original = useRef(field.label);
  const { draft, setDraft, flush } = useLiveText(field.label, (label) => (
    dispatch(updateField(field.id, { label }))
  ));
  return (
    <textarea
      autoFocus
      aria-label="Question label"
      spellCheck
      rows={1}
      value={draft}
      className="pointer-events-auto absolute m-0 resize-none overflow-hidden rounded-sm border-0 bg-[var(--canvas-bg,transparent)] p-0 outline-2 outline-offset-2 outline-[var(--ring)] focus:outline"
      // a wrapped label wraps the same way here, at its own width; the box grows if the edit gets longer
      style={{ top: box.top, left: box.left, width: box.width, minHeight: box.height, ...box.font }}
      ref={(node) => { if (node) { node.style.height = "auto"; node.style.height = `${Math.max(node.scrollHeight, box.height)}px`; } }}
      onChange={(event) => setDraft(event.currentTarget.value.replace(/\s*\n\s*/g, " "))}
      onBlur={() => {
        flush();
        onDone(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          flush();
          onDone(true);
        } else if (event.key === "Escape") {
          // undo anything already committed while typing, then leave
          event.preventDefault();
          event.stopPropagation();
          setDraft(original.current);
          flush();
          onDone(true);
        }
      }}
    />
  );
}

export function Canvas({
  def,
  selection,
  select,
  dispatch,
}: {
  def: FormDefinition;
  selection: Selection;
  select: (selection: Selection) => void;
  dispatch: (command: Command | null) => void;
}) {
  const pageIndex = selectedPageIndex(def, selection);
  const pageId = def.pages[pageIndex].id;
  const pageStructure = def.pages.map((page) => page.id).join("|");
  const previewKey = `${pageStructure}${pageIndex}`;
  const [visiblePage, setVisiblePage] = useState({ previewKey, index: pageIndex });
  const visiblePageIndex = visiblePage.previewKey === previewKey ? visiblePage.index : pageIndex;
  const visiblePageId = selection.kind === "screen" ? undefined : def.pages[visiblePageIndex]?.id;
  const selectedFieldId = selection.kind === "field" ? selection.fieldId : null;
  const selectedField = selectedFieldId ? def.fields.find((field) => field.id === selectedFieldId) : undefined;
  const hostRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>({ gaps: [], label: null });
  // the field whose label is open, and whether focus returns to its button when it closes
  const [editingId, setEditingId] = useState<string | null>(null);
  const [refocusLabel, setRefocusLabel] = useState(false);
  const editingLabel = editingId !== null && editingId === selectedFieldId;

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // only a real change re-renders, so a mutation that moves nothing cannot feed back into another
    const update = () => {
      const next = measure(host, def, selectedFieldId);
      setLayout((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
    };
    update();
    // a question drawn after this effect (the focus layout's stack, a lazy field) adds no size to the host,
    // so watch the form's content too, not only its size
    const mutations = typeof MutationObserver === "undefined" ? null : new MutationObserver(update);
    mutations?.observe(host, { childList: true, subtree: true });
    if (typeof ResizeObserver === "undefined") return () => mutations?.disconnect();
    // a lazy field loading, a long answer or the pane resizing all move the gaps
    const observer = new ResizeObserver(update);
    observer.observe(host);
    host.querySelectorAll("[data-field-id]").forEach((element) => observer.observe(element));
    return () => {
      observer.disconnect();
      mutations?.disconnect();
    };
  }, [def, selectedFieldId, visiblePageIndex, selection.kind]);

  function insertAt(type: FieldType, slot: CanvasSlot) {
    const fieldId = newId();
    dispatch(insertField(type, slot.pageId, slot.index, fieldId));
    select({ kind: "field", fieldId });
  }

  return (
    <div className="flex items-center justify-center py-2 lg:min-h-full" data-canvas-page-id={visiblePageId}>
      <div className="w-full max-w-2xl">
        <div className="mb-3 flex items-center justify-between gap-3">
          {/* a welcome or thank-you screen is not one of the pages */}
          {selection.kind === "screen" ? <span /> : (
            <span data-canvas-page className="text-sm text-muted">Page {visiblePageIndex + 1} of {def.pages.length}</span>
          )}
          {def.layout === "focus" ? (
            <Chip tone="quiet" size="sm" icon={<Icon name="focus" />}>Focus layout</Chip>
          ) : null}
        </div>
        {visiblePageId && !def.fields.some((field) => field.pageId === visiblePageId) ? (
          <div data-canvas-empty className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-border px-3 py-2 text-sm text-muted">
            <p>This page has no questions yet. Add one here or from the left.</p>
            <AddQuestionMenu
              name="Add question to this page"
              onPick={(type) => insertAt(type, { pageId: visiblePageId, index: 0 })}
            />
          </div>
        ) : null}
        {/* the card IS the sheet: the form paints its own background to the card's edge and
            carries the page margin itself (.pf-form--*), so this frame adds no padding */}
        <div
          data-canvas-preview
          className="relative rounded-xl border border-border bg-card text-fg shadow-[var(--fx-shadow-md)]"
        >
          {/* every field is clickable to select — say so on hover, before the click */}
          <style>{`
            [data-canvas-preview] [data-field-id] { cursor: pointer }
            [data-canvas-preview] [data-field-id]:hover { outline: 2px solid color-mix(in srgb, var(--accent) 60%, transparent); outline-offset: 4px; border-radius: 2px }
          `}</style>
          {selectedFieldId ? (
            <style>{`[data-canvas-preview] [data-field-id="${selectedFieldId}"] { outline: 2px solid var(--ring) !important; outline-offset: 4px; border-radius: 2px }`}</style>
          ) : null}
          {editingLabel ? (
            <style>{`[data-field-id="${selectedFieldId}"] > .pf-label, [data-field-id="${selectedFieldId}"] .pf-statement-title, [data-field-id="${selectedFieldId}"] .pf-section { visibility: hidden }`}</style>
          ) : null}
          <div ref={hostRef}>
            <Form
              key={previewKey}
              definition={def}
              mode="preview"
              authoring
              initialPageId={pageId}
              previewScreen={selection.kind === "screen" ? selection.screen : undefined}
              onFieldClick={(fieldId) => select({ kind: "field", fieldId })}
              onPageChange={(_pageId, index) => setVisiblePage({ previewKey, index })}
            />
          </div>
          {/* the working layer sits over the form, so the form stays what respondents see */}
          <div className="pointer-events-none absolute inset-0">
            {/* in reading order, so Tab moves down the page: the gaps above the label, the label, then the rest */}
            {layout.gaps.filter((gap) => !layout.label || gap.top <= layout.label.top).map((gap) => (
              <div
                key={`${gap.pageId}:${gap.index}`}
                data-canvas-gap
                data-page-id={gap.pageId}
                data-index={gap.index}
                className="group pointer-events-auto absolute inset-x-0 flex h-5 items-center justify-center"
                style={{ top: gap.top - 10 }}
              >
                <AddQuestionMenu
                  name={gap.index === 0 ? "Add question before question 1" : `Add question after question ${gap.index}`}
                  className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
                  onPick={(type) => insertAt(type, gap)}
                />
              </div>
            ))}
            {selectedField && layout.label ? (
              editingLabel ? (
                <LabelEditor
                  key={selectedField.id}
                  field={selectedField}
                  box={layout.label}
                  dispatch={dispatch}
                  onDone={(byKeyboard) => {
                    setEditingId(null);
                    setRefocusLabel(byKeyboard);
                  }}
                />
              ) : (
                <button
                  type="button"
                  aria-label="Edit label"
                  autoFocus={refocusLabel}
                  onFocus={() => setRefocusLabel(false)}
                  data-canvas-over-field={selectedField.id}
                  className="pointer-events-auto absolute cursor-text rounded-sm bg-transparent fx-focusable"
                  style={{
                    top: layout.label.top,
                    left: layout.label.left,
                    width: layout.label.width,
                    height: layout.label.height,
                  }}
                  onClick={() => setEditingId(selectedField.id)}
                />
              )
            ) : null}
            {layout.gaps.filter((gap) => layout.label !== null && gap.top > layout.label.top).map((gap) => (
              <div
                key={`${gap.pageId}:${gap.index}`}
                data-canvas-gap
                data-page-id={gap.pageId}
                data-index={gap.index}
                className="group pointer-events-auto absolute inset-x-0 flex h-5 items-center justify-center"
                style={{ top: gap.top - 10 }}
              >
                <AddQuestionMenu
                  name={gap.index === 0 ? "Add question before question 1" : `Add question after question ${gap.index}`}
                  className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
                  onPick={(type) => insertAt(type, gap)}
                />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
