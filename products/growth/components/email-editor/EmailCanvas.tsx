"use client";

import type { CSSProperties, MouseEvent } from "react";
import type { Editor } from "@tiptap/core";
import { BlockCanvas } from "@/packages/brand/react/BlockCanvas";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { BLOCK_LABEL, COLUMN_KINDS, type Block, type ColumnChild, type ColumnsBlock, type EmailDocument } from "@/lib/design/document";
import { FONTS, SPACE, TYPE } from "@/lib/design/palette";
import { canvasBlockHtml, canvasFooterHtml, canvasLook, type MergeValues } from "@/lib/design/render";
import "@/components/emails/emails.css";
import { showWords } from "@/lib/design/conditions";
import type { AskContext } from "@/lib/feedback/ask-shapes";
import { DRAG_TYPE, duplicateBlock, insertInColumn, isBlockType, removeBlock, reorder, reorderColumn, updateBlock, type AnyBlock } from "./editor-state";
import { RichText, type RichKind, type RichValue } from "./RichText";

/**
 * The parts that are not words are drawn from the renderer's own markup, so the canvas looks as the
 * email will. Words are edited in place.
 */

export interface Look {
  companyAccent: string | null;
  company: { name: string; address: string | null; logoUrl?: string | null };
  baseUrl: string;
  unsubscribeUrl: string;
  values: MergeValues;
  asks?: AskContext;
}

export interface CanvasProps {
  doc: EmailDocument;
  look: Look;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** `key` names typing in one place, which Undo takes as one step. */
  onChange: (doc: EmailDocument, key?: string) => void;
  /** The palette adds at this index next. */
  onInsertAt: (index: number) => void;
  onDropAt: (index: number, type: Block["type"]) => void;
  onActivateText: (editor: Editor, kind: RichKind, blockId: string) => void;
  /** By block id: shown on the block as a quiet note. */
  notes: ReadonlyMap<string, string>;
  onChooseImage: (blockId: string) => void;
}

/** Links in the canvas go nowhere: pressing one selects its block. */
const stayHere = (event: MouseEvent) => {
  if ((event.target as HTMLElement).closest("a")) event.preventDefault();
};

/** A block shown by a condition says so on its tag: "Text: Only Customers". */
const labelled = <T extends AnyBlock>(blocks: readonly T[], conditions: EmailDocument["settings"]["conditions"] = []) =>
  blocks.map((block) => {
    const who = "show" in block ? showWords(block.show, conditions ?? []) : null;
    return { id: block.id, label: who ? `${BLOCK_LABEL[block.type]}: ${who}` : BLOCK_LABEL[block.type], block };
  });

export function EmailCanvas(props: CanvasProps) {
  const { doc, look, selected, onSelect, onChange } = props;
  const { palette, width, contentWidth } = canvasLook(doc, look.companyAccent);
  const vars = {
    "--gw-ink": palette.light.ink,
    "--gw-muted": palette.light.muted,
    "--gw-link": palette.light.link,
    "--gw-accent": palette.accent,
    "--gw-gap": `${SPACE.paragraph}px`,
    "--gw-indent": `${SPACE.indent}px`,
    "--gw-item": `${SPACE.item}px`,
    "--fx-block-gap": `${SPACE.block}px`,
    "--gw-card-x": `${SPACE.cardX}px`,
    "--gw-card-y": `${SPACE.cardY}px`,
    "--gw-card-x-phone": `${SPACE.cardXPhone}px`,
    "--gw-card-y-phone": `${SPACE.cardYPhone}px`,
    background: palette.light.ground,
    color: palette.light.ink,
    fontFamily: FONTS.body,
  } as CSSProperties;
  const card: CSSProperties = {
    maxWidth: width,
    background: palette.light.surface,
    borderColor: palette.light.border,
    borderRadius: SPACE.radius,
    fontSize: TYPE.body,
    lineHeight: TYPE.bodyLine,
  };
  const logo = doc.settings.logo && look.company.logoUrl;
  return (
    <div className="growth-mail" style={vars} onClickCapture={stayHere}>
      {doc.settings.webCopy?.show ? (
        <p className="growth-mail-webcopy" style={{ color: palette.light.footer, fontSize: TYPE.footer, maxWidth: width }}>
          {doc.settings.webCopy.words}
        </p>
      ) : null}
      {logo ? <img className="growth-mail-logo" src={look.company.logoUrl!} alt={look.company.name} /> : null}
      <div className="growth-mail-card" style={card}>
        <BlockCanvas
          frame="tagged"
          label="Email"
          blocks={labelled(doc.blocks, doc.settings.conditions)}
          selected={selectedTop(doc, selected)}
          onSelect={(id) => onSelect(id)}
          onReorder={(next) => onChange(reorder(doc, next.map((b) => b.id)))}
          onDuplicate={(b) => {
            const done = duplicateBlock(doc, b.id);
            onChange(done.doc);
            if (done.id) onSelect(done.id);
          }}
          onRemove={(b) => {
            onChange(removeBlock(doc, b.id));
            onSelect(null);
          }}
          onInsert={props.onInsertAt}
          acceptDrop={(types) => types.includes(DRAG_TYPE)}
          onDrop={(index, data) => {
            const type = data.getData(DRAG_TYPE);
            if (isBlockType(type)) props.onDropAt(index, type);
          }}
          empty={<p className="growth-mail-hint">This email is empty. Add a block from the list, drag one here, or draft it with AI.</p>}
          renderBlock={(item) => <BlockView block={item.block} canvas={props} width={contentWidth} />}
        />
      </div>
      <div
        className="growth-mail-footer"
        data-selected={selected === "footer" || undefined}
        role="button"
        tabIndex={0}
        aria-label="Footer: the company, its address, why the reader gets this and the unsubscribe link"
        onClick={() => onSelect("footer")}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect("footer");
          }
        }}
        style={{ maxWidth: width }}
      >
        <div inert dangerouslySetInnerHTML={{ __html: canvasFooterHtml(doc, look) }} />
      </div>
    </div>
  );
}

function selectedTop(doc: EmailDocument, id: string | null): string | null {
  if (!id) return null;
  for (const top of doc.blocks) {
    if (top.id === id) return id;
    if (top.type === "columns" && top.columns.some((c) => c.blocks.some((b) => b.id === id))) return top.id;
  }
  return null;
}

function BlockView({ block: b, canvas, width }: { block: AnyBlock; canvas: CanvasProps; width: number }) {
  const { doc, look, onChange } = canvas;
  const set = (next: AnyBlock, key?: string) => onChange(updateBlock(doc, b.id, () => next), key);
  const text = (kind: RichKind, value: RichValue, change: (v: RichValue) => AnyBlock, style: CSSProperties, placeholder: string) => (
    <RichText
      kind={kind}
      value={value}
      label={`${BLOCK_LABEL[b.type]} text`}
      placeholder={placeholder}
      className="growth-mail-text"
      style={style}
      onChange={(v) => set(change(v), `text:${b.id}`)}
      onActivate={(editor, k) => canvas.onActivateText(editor, k, b.id)}
    />
  );
  const html = (fragment: string, style?: CSSProperties) => <div className="growth-mail-html" style={style} dangerouslySetInnerHTML={{ __html: fragment }} />;
  const note = canvas.notes.get(b.id);
  const noteChip = note ? (
    <Chip size="sm" tone="warning" className="growth-mail-note" icon={<Icon name="triangle-alert" />}>
      {note}
    </Chip>
  ) : null;

  switch (b.type) {
    case "text":
      return text("rich", b.content, (v) => ({ ...b, content: v as typeof b.content }), { textAlign: b.align }, "Write something worth reading.");
    case "heading": {
      const size = b.level === 1 ? TYPE.h1 : TYPE.h2;
      return text("line", b.content, (v) => ({ ...b, content: v as typeof b.content }), { textAlign: b.align, fontFamily: FONTS.display, fontSize: size, lineHeight: TYPE.headingLine, fontWeight: b.level === 1 ? 700 : 600, letterSpacing: "-0.01em" }, b.level === 1 ? "A heading" : "A smaller heading");
    }
    case "quote":
      return (
        <div className="growth-mail-quote" style={{ borderInlineStartColor: "var(--gw-accent)" }}>
          {text("quote", b.content, (v) => ({ ...b, content: v as typeof b.content }), { fontSize: TYPE.quote, lineHeight: 1.5, fontStyle: "italic" }, "Their words, as they said them.")}
          {b.attribution ? <p className="growth-mail-by" style={{ fontSize: TYPE.small }}>{b.attribution}</p> : null}
        </div>
      );
    case "image":
      if (!b.src) {
        return (
          <div className="growth-mail-empty">
            <Icon name="image" />
            <span>No picture yet</span>
            <Button type="button" size="sm" onClick={() => canvas.onChooseImage(b.id)}>
              Choose a picture
            </Button>
          </div>
        );
      }
      return (
        <>
          {html(canvasBlockHtml(doc, b, look, width))}
          {noteChip}
        </>
      );
    case "button":
      return (
        <>
          {html(canvasBlockHtml(doc, b, look, width), { textAlign: b.align })}
          {noteChip}
        </>
      );
    case "divider":
      return html(canvasBlockHtml(doc, b, look, width), { paddingBlock: SPACE.block / 2 });
    case "spacer":
      return html(canvasBlockHtml(doc, b, look, width));
    case "columns":
      return <Columns block={b} canvas={canvas} width={width} />;
    case "html": {
      // In a box of its own: the email's markup can reach nothing of the editor around it.
      const drawn = canvasBlockHtml(doc, b, look, width);
      if (drawn) return html(drawn, { contain: "content", overflowX: "auto" });
      return (
        <div className="growth-mail-empty">
          <Icon name="code" />
          <span>HTML: paste yours in its settings</span>
        </div>
      );
    }
    default: {
      const drawn = canvasBlockHtml(doc, b, look, width);
      if (drawn) return html(drawn);
      return (
        <div className="growth-mail-empty">
          <Icon name="gauge" />
          <span>{BLOCK_LABEL[b.type]}: choose what it asks in its settings</span>
        </div>
      );
    }
  }
}

function Columns({ block, canvas, width }: { block: ColumnsBlock; canvas: CanvasProps; width: number }) {
  const { doc, onChange, onSelect } = canvas;
  const half = Math.floor(width / 2) - SPACE.columnGap / 2;
  return (
    <div className="growth-mail-columns" style={{ gap: SPACE.columnGap }}>
      {([0, 1] as const).map((column) => (
        <div key={column} className="growth-mail-column">
          <BlockCanvas
            frame="tagged"
            label={column === 0 ? "First column" : "Second column"}
            blocks={labelled(block.columns[column].blocks)}
            selected={canvas.selected}
            onSelect={(id) => id && onSelect(id)}
            onReorder={(next) => onChange(reorderColumn(doc, block.id, column, next.map((b) => b.id)))}
            onDuplicate={(item) => {
              const done = duplicateBlock(doc, item.id);
              onChange(done.doc);
              if (done.id) onSelect(done.id);
            }}
            onRemove={(item) => {
              onChange(removeBlock(doc, item.id));
              onSelect(block.id);
            }}
            acceptDrop={(types) => types.includes(DRAG_TYPE)}
            onDrop={(index, data) => {
              const type = data.getData(DRAG_TYPE);
              if (!(COLUMN_KINDS as readonly string[]).includes(type)) return;
              const done = insertInColumn(doc, block.id, column, type as ColumnChild["type"], index);
              onChange(done.doc);
              onSelect(done.id);
            }}
            empty={<p className="growth-mail-hint">An empty column.</p>}
            renderBlock={(item) => <BlockView block={item.block} canvas={canvas} width={half} />}
          />
          <div className="growth-mail-column-add" aria-label={`Add to the ${column === 0 ? "first" : "second"} column`} role="group">
            {COLUMN_KINDS.map((type) => (
              <Button
                key={type}
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  const done = insertInColumn(doc, block.id, column, type);
                  onChange(done.doc);
                  onSelect(done.id);
                }}
              >
                <Icon name="plus" />
                {BLOCK_LABEL[type]}
              </Button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
