"use client";

import type { CSSProperties, FormEvent, MouseEvent, ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import { BlockCanvas } from "@/packages/brand/react/BlockCanvas";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { RichText, type RichKind, type RichValue } from "@/components/email-editor/RichText";
import type { InlineNode, PlainInline } from "@/lib/design/document";
import {
  PAGE_BLOCK_LABEL,
  PAGE_COLUMN_KINDS,
  PAGE_LIMITS,
  PAGE_SLOT_KINDS,
  type AnyPageBlock,
  type HeroBlock,
  type PageBlock,
  type PageBlockType,
  type PageColumnChild,
  type PageColumnsBlock,
  type PageDocument,
  type PersonaliseBlock,
} from "@/lib/pages/document";
import { footerHtml, heroParts, pageBlockHtml, pageStyle, type PageContext } from "@/lib/pages/render";
import { PERSONALISE_WORDS } from "@/lib/pages/words";
import { duplicatePageBlock, insertInPageColumn, isHolder, isPageBlockType, listsOf, PAGE_DRAG_TYPE, removePageBlock, reorderPage, reorderPageColumn, updatePageBlock } from "./page-state";

/**
 * The renderer's own stylesheet and markup, so the canvas is the page and not an imitation of it. No
 * merge fields: a visitor has no values to fill one.
 */

export interface PageCanvasProps {
  doc: PageDocument;
  page: PageContext;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** `key` names typing in one place, which Undo takes as one step. */
  onChange: (doc: PageDocument, key?: string) => void;
  onInsertAt: (index: number) => void;
  onDropAt: (index: number, type: PageBlock["type"]) => void;
  onActivateText: (editor: Editor, kind: RichKind, blockId: string) => void;
  /** By block id: a quiet note on the block. */
  notes: ReadonlyMap<string, string>;
  onChooseImage: (blockId: string) => void;
  /** A studio proposal, drawn in its block's place, read only, until Use it or Keep mine. */
  proposed?: { blockId: string; block: PageBlock; actions: ReactNode } | null;
  ideas?: Readonly<Record<string, ReactNode>>;
  /**
   * The rest are for another document made of a page's blocks (a blog post); a page passes none of them.
   * `kinds`: what a drag from the palette may drop, and each block's name (a page's by default).
   */
  kinds?: ReadonlyArray<{ type: PageBlockType; label: string }>;
  lead?: ReactNode;
  /** In place of the company's name or logo (a post's: the blog's, with its menu), drawn as chrome. */
  header?: string;
  /** False leaves the footer out (a post's footer is the blog's). */
  footer?: boolean;
  /** A page's `gp-h1` and `gp-h2` by default. */
  headingClass?: (level: 1 | 2) => string;
  /** Enter in a text block's empty last paragraph, and Backspace in it when it holds nothing. */
  writing?: { onEnterAtEmptyEnd: (blockId: string) => void; onBackspaceWhenEmpty: (blockId: string) => void };
  label?: string;
  emptyHint?: string;
}

/** A document that adds its own rules writes them under this class too. */
export const PAGE_CANVAS_SCOPE = "gp-canvas";
const SCOPE = PAGE_CANVAS_SCOPE;

/** Links in the canvas go nowhere and its forms post nothing: pressing one selects its block. */
const stayHere = (event: MouseEvent) => {
  if ((event.target as HTMLElement).closest("a")) event.preventDefault();
};
const postNothing = (event: FormEvent) => event.preventDefault();

const labelled = <T extends AnyPageBlock>(blocks: readonly T[], kinds?: ReadonlyArray<{ type: PageBlockType; label: string }>) =>
  blocks.map((block) => ({ id: block.id, label: kinds?.find((k) => k.type === block.type)?.label ?? PAGE_BLOCK_LABEL[block.type], block }));

/** Not trimmed: this runs on every keystroke, and a trim takes away the space just typed. */
const asLine = (words: string): PlainInline[] => (words ? [{ type: "text", text: words }] : []);
const fromLine = (value: RichValue): string => (value as ReadonlyArray<InlineNode | PlainInline>).map((n) => (n.type === "text" ? n.text : n.type === "hardBreak" ? " " : "")).join("");

export function PageCanvas(props: PageCanvasProps) {
  const { doc, page, selected, onSelect, onChange } = props;
  // The rich text editor's own spacing reads the email canvas's names: here they are the page's.
  const vars = { "--gw-gap": ".85em", "--gw-indent": "1.4em", "--gw-item": ".3em", "--gw-link": "var(--gp-link)", "--gw-muted": "var(--gp-muted)" } as CSSProperties;
  const header = doc.settings.header.show && Boolean(page.company.logoUrl || page.company.name);
  const footer = footerHtml(doc, page) || `<footer class="gp-footer"><div class="gp-wrap"><p>The footer: add words, your postal address or a link to your privacy notice.</p></div></footer>`;
  return (
    <div className={`${SCOPE} growth-page-canvas`} style={vars} onClickCapture={stayHere} onSubmitCapture={postNothing}>
      <style dangerouslySetInnerHTML={{ __html: pageStyle(doc, page.companyAccent, SCOPE) }} />
      {props.header !== undefined ? (
        <div className="growth-page-chrome" inert dangerouslySetInnerHTML={{ __html: props.header }} />
      ) : header ? (
        <div className="gp-header growth-page-chrome" aria-hidden="true">
          <div className="gp-wrap">{page.company.logoUrl ? <img className="gp-logo" src={page.company.logoUrl} alt="" /> : <p className="gp-company">{page.company.name}</p>}</div>
        </div>
      ) : null}
      <div className="gp-main growth-page-blocks">
        {props.lead}
        <BlockCanvas
          label={props.label ?? "Page"}
          frame="tagged"
          blocks={labelled(doc.blocks, props.kinds)}
          selected={selectedTop(doc, selected)}
          onSelect={(id) => onSelect(id)}
          onReorder={(next) => onChange(reorderPage(doc, next.map((b) => b.id)))}
          onDuplicate={(b) => {
            const done = duplicatePageBlock(doc, b.id);
            onChange(done.doc);
            if (done.id) onSelect(done.id);
          }}
          onRemove={(b) => {
            onChange(removePageBlock(doc, b.id));
            onSelect(null);
          }}
          onInsert={props.onInsertAt}
          acceptDrop={(types) => types.includes(PAGE_DRAG_TYPE)}
          onDrop={(index, data) => {
            const type = data.getData(PAGE_DRAG_TYPE);
            if (isPageBlockType(type) && (!props.kinds || props.kinds.some((k) => k.type === type))) props.onDropAt(index, type);
          }}
          empty={<p className="growth-page-hint">{props.emptyHint ?? "Add a hero to start, or pick a block on the left."}</p>}
          proposed={props.proposed ? { id: props.proposed.blockId, tag: "From the studio", actions: props.proposed.actions } : null}
          renderBlock={(item, state) =>
            state.proposed && props.proposed ? (
              item.block.type === "hero" ? (
                <Html html={pageBlockHtml(doc, props.proposed.block, page)} />
              ) : (
                <div className="gp-wrap">
                  <Html html={pageBlockHtml(doc, props.proposed.block, page)} />
                </div>
              )
            ) : item.block.type === "hero" ? (
              <BlockView block={item.block} canvas={props} />
            ) : (
              <div className="gp-wrap">{<BlockView block={item.block} canvas={props} />}</div>
            )
          }
        />
      </div>
      {props.footer === false ? null : (
        <div
          className="growth-page-footer"
          data-selected={selected === "footer" || undefined}
          role="button"
          tabIndex={0}
          aria-label="Footer: the company's name, its words, its address and the privacy link"
          onClick={() => onSelect("footer")}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onSelect("footer");
            }
          }}
        >
          <div inert dangerouslySetInnerHTML={{ __html: footer }} />
        </div>
      )}
    </div>
  );
}

function selectedTop(doc: PageDocument, id: string | null): string | null {
  if (!id) return null;
  for (const top of doc.blocks) {
    if (top.id === id) return id;
    if (isHolder(top) && listsOf(top).some((blocks) => blocks.some((b) => b.id === id))) return top.id;
  }
  return null;
}

/** Out of the keyboard's way: pressing it selects its block. */
const Html = ({ html, className }: { html: string; className?: string }) => <div className={`growth-page-html${className ? ` ${className}` : ""}`} inert dangerouslySetInnerHTML={{ __html: html }} />;

function NoPicture({ onChoose, words = "No picture yet" }: { onChoose: () => void; words?: string }) {
  return (
    <div className="growth-page-empty">
      <Icon name="image" />
      <span>{words}</span>
      <Button type="button" size="sm" onClick={onChoose}>
        Choose a picture
      </Button>
    </div>
  );
}

function BlockView({ block: b, canvas }: { block: AnyPageBlock; canvas: PageCanvasProps }) {
  const { doc, page, onChange } = canvas;
  const set = (next: AnyPageBlock, key?: string) => onChange(updatePageBlock(doc, b.id, () => next), key);
  const writing = b.type === "text" ? canvas.writing : undefined;
  const text = (kind: RichKind, value: RichValue, change: (v: RichValue) => AnyPageBlock, className: string, placeholder: string, label = `${PAGE_BLOCK_LABEL[b.type]} text`) => (
    <RichText
      kind={kind}
      merge={false}
      value={value}
      label={label}
      placeholder={placeholder}
      className={`growth-mail-text ${className}`}
      onChange={(v) => set(change(v), `text:${b.id}:${label}`)}
      onActivate={(editor, k) => canvas.onActivateText(editor, k, b.id)}
      onEnterAtEmptyEnd={writing ? () => writing.onEnterAtEmptyEnd(b.id) : undefined}
      onBackspaceWhenEmpty={writing ? () => writing.onBackspaceWhenEmpty(b.id) : undefined}
    />
  );
  const note = canvas.notes.get(b.id);
  const noteChip = note ? (
    <Chip size="sm" tone="warning" className="growth-page-note" icon={<Icon name="triangle-alert" />}>
      {note}
    </Chip>
  ) : null;
  const center = "align" in b && b.align === "center" ? " gp-center" : "";

  switch (b.type) {
    case "hero":
      return (
        <>
          <Hero block={b} canvas={canvas} text={text} />
          {noteChip}
        </>
      );
    case "heading":
      return text("line", b.content, (v) => ({ ...b, content: v as typeof b.content }), `${canvas.headingClass ? canvas.headingClass(b.level) : b.level === 1 ? "gp-h1" : "gp-h2"} gp-prose${center}`, b.level === 1 ? "A heading" : "A smaller heading");
    case "text":
      return text("rich", b.content, (v) => ({ ...b, content: v as typeof b.content }), `gp-text gp-prose${center}`, "Write something worth reading.");
    case "quote":
      return (
        <figure className="gp-quote gp-prose">
          <blockquote>{text("quote", b.content, (v) => ({ ...b, content: v as typeof b.content }), "", "Their words, as they said them.")}</blockquote>
          {b.attribution ? <figcaption>{b.attribution}</figcaption> : null}
        </figure>
      );
    case "image":
      if (!b.src) return canvas.ideas?.[b.id] ?? <NoPicture onChoose={() => canvas.onChooseImage(b.id)} />;
      return (
        <>
          <Html html={pageBlockHtml(doc, b, page)} />
          {noteChip}
        </>
      );
    case "columns":
      return <Columns block={b} canvas={canvas} />;
    case "personalise":
      return <Slots block={b} canvas={canvas} />;
    default: {
      const html = pageBlockHtml(doc, b, page);
      return (
        <>
          {html ? <Html html={html} /> : <p className="growth-page-hint">{PAGE_BLOCK_LABEL[b.type]}: set it up on the right.</p>}
          {noteChip}
        </>
      );
    }
  }
}

function Hero({ block: b, canvas, text }: { block: HeroBlock; canvas: PageCanvasProps; text: (kind: RichKind, value: RichValue, change: (v: RichValue) => AnyPageBlock, className: string, placeholder: string, label?: string) => ReactNode }) {
  const parts = heroParts(b, canvas.page, { draft: true });
  const wantsPicture = !b.image.src && b.layout !== "behind";
  const classes = wantsPicture ? parts.classes.replace(" gp-hero-solo", "") : parts.classes;
  return (
    <section className={classes}>
      {parts.background ? <div inert dangerouslySetInnerHTML={{ __html: parts.background }} /> : null}
      <div className="gp-wrap gp-hero-inner">
        <div className="gp-hero-words">
          {text("line", asLine(b.heading), (v) => ({ ...b, heading: fromLine(v) }), "gp-hero-title", "The page's heading", "Hero heading")}
          {text("line", asLine(b.text), (v) => ({ ...b, text: fromLine(v) }), "gp-hero-text", "A line or two under it", "Hero words")}
          {parts.action ? <Html html={parts.action} /> : null}
        </div>
        {parts.media ? <Html html={parts.media} /> : wantsPicture ? (canvas.ideas?.[b.id] ?? <NoPicture onChoose={() => canvas.onChooseImage(b.id)} words="No picture: the words take the width" />) : null}
      </div>
      {b.layout === "behind" && !b.image.src ? <div className="gp-wrap growth-page-behind">{canvas.ideas?.[b.id] ?? <NoPicture onChoose={() => canvas.onChooseImage(b.id)} words="A picture goes behind the words" />}</div> : null}
    </section>
  );
}

function Slots({ block, canvas }: { block: PersonaliseBlock; canvas: PageCanvasProps }) {
  const { doc, onChange, onSelect } = canvas;
  const names = [PERSONALISE_WORDS.yesSlot(block.for.who), PERSONALISE_WORDS.noSlot];
  return (
    <div className="growth-page-slots">
      {[block.yes, block.no].map((blocks, column) => (
        <div key={column} className="growth-page-slot">
          <p className="growth-page-slot-name">{names[column]}</p>
          <BlockCanvas
            label={names[column]!}
            blocks={labelled(blocks)}
            selected={canvas.selected}
            onSelect={(id) => id && onSelect(id)}
            onReorder={(next) => onChange(reorderPageColumn(doc, block.id, column, next.map((b) => b.id)))}
            onDuplicate={(item) => {
              const done = duplicatePageBlock(doc, item.id);
              onChange(done.doc);
              if (done.id) onSelect(done.id);
            }}
            onRemove={(item) => {
              onChange(removePageBlock(doc, item.id));
              onSelect(block.id);
            }}
            acceptDrop={(types) => types.includes(PAGE_DRAG_TYPE)}
            onDrop={(index, data) => {
              const type = data.getData(PAGE_DRAG_TYPE);
              if (!(PAGE_SLOT_KINDS as readonly string[]).includes(type)) return;
              const done = insertInPageColumn(doc, block.id, column, type as (typeof PAGE_SLOT_KINDS)[number], index);
              onChange(done.doc);
              onSelect(done.id);
            }}
            empty={<p className="growth-page-hint">{PERSONALISE_WORDS.emptySlot}</p>}
            renderBlock={(item) => <BlockView block={item.block} canvas={canvas} />}
          />
          {blocks.length < PAGE_LIMITS.personaliseSlotBlocks ? (
            <div className="growth-page-column-add" aria-label={`Add to ${names[column]!.toLowerCase()}`} role="group">
              {PAGE_SLOT_KINDS.map((type) => (
                <Button
                  key={type}
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    const done = insertInPageColumn(doc, block.id, column, type);
                    onChange(done.doc);
                    onSelect(done.id);
                  }}
                >
                  <Icon name="plus" />
                  {PAGE_BLOCK_LABEL[type]}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function Columns({ block, canvas }: { block: PageColumnsBlock; canvas: PageCanvasProps }) {
  const { doc, onChange, onSelect } = canvas;
  const ordinal = ["first", "second", "third"];
  return (
    <div className={`gp-cols gp-cols-${block.columns.length === 3 ? 3 : 2}`}>
      {block.columns.map((col, column) => (
        <div key={column} className="gp-col growth-page-column">
          <BlockCanvas
            label={`The ${ordinal[column]} column`}
            blocks={labelled(col.blocks)}
            selected={canvas.selected}
            onSelect={(id) => id && onSelect(id)}
            onReorder={(next) => onChange(reorderPageColumn(doc, block.id, column, next.map((b) => b.id)))}
            onDuplicate={(item) => {
              const done = duplicatePageBlock(doc, item.id);
              onChange(done.doc);
              if (done.id) onSelect(done.id);
            }}
            onRemove={(item) => {
              onChange(removePageBlock(doc, item.id));
              onSelect(block.id);
            }}
            acceptDrop={(types) => types.includes(PAGE_DRAG_TYPE)}
            onDrop={(index, data) => {
              const type = data.getData(PAGE_DRAG_TYPE);
              if (!(PAGE_COLUMN_KINDS as readonly string[]).includes(type)) return;
              const done = insertInPageColumn(doc, block.id, column, type as PageColumnChild["type"], index);
              onChange(done.doc);
              onSelect(done.id);
            }}
            empty={<p className="growth-page-hint">An empty column.</p>}
            renderBlock={(item) => <BlockView block={item.block} canvas={canvas} />}
          />
          {col.blocks.length < PAGE_LIMITS.columnBlocks ? (
            <div className="growth-page-column-add" aria-label={`Add to the ${ordinal[column]} column`} role="group">
              {PAGE_COLUMN_KINDS.map((type) => (
                <Button
                  key={type}
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    const done = insertInPageColumn(doc, block.id, column, type);
                    onChange(done.doc);
                    onSelect(done.id);
                  }}
                >
                  <Icon name="plus" />
                  {PAGE_BLOCK_LABEL[type]}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
