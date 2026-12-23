"use client";

import type { KeyboardEvent } from "react";
import type { Editor } from "@tiptap/core";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { RichText, type RichKind, type RichValue } from "@/components/email-editor/RichText";
import { PAGE_CANVAS_SCOPE } from "@/components/page-editor/PageCanvas";
import type { PostDocument, PostHead as Head } from "@/lib/blog/document";
import { postBylineHtml, postCoverHtml, postSection, postStyle, type PostContext } from "@/lib/blog/render";
import type { PlainInline } from "@/lib/design/document";

/**
 * Enter in the headline goes to the standfirst, and Enter there into the first text block, so a writer
 * starts without the mouse.
 */

export interface PostHeadProps {
  doc: PostDocument;
  ctx: Pick<PostContext, "blog" | "images" | "dates">;
  /** `key` names typing in one place, which Undo takes as one step. */
  onHead: (patch: Partial<Head>, key?: string) => void;
  coverSelected: boolean;
  onSelectCover: () => void;
  onChooseCover: () => void;
  onEditByline: () => void;
  onChooseCategory: () => void;
  onIntoBlocks: () => void;
  onActivateText: (editor: Editor, kind: RichKind) => void;
}

const asLine = (words: string): PlainInline[] => (words ? [{ type: "text", text: words }] : []);
/** Spaces kept: trimming here would take a space away as it is typed (the schema trims on save). */
const fromLine = (value: RichValue): string => (value as readonly PlainInline[]).map((n) => (n.type === "text" ? n.text : "")).join("");

function HeadLine({ value, onChange, onEnter, label, placeholder, className, onActivate }: { value: string; onChange: (v: string) => void; onEnter: () => void; label: string; placeholder: string; className: string; onActivate: (editor: Editor, kind: RichKind) => void }) {
  // Enter is the head's own here, before the editor (which ignores it in one line) sees it.
  const onKeyDownCapture = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    onEnter();
  };
  return (
    <div onKeyDownCapture={onKeyDownCapture}>
      <RichText kind="line" merge={false} value={asLine(value)} label={label} placeholder={placeholder} className={`growth-mail-text ${className}`} onChange={(v) => onChange(fromLine(v))} onActivate={onActivate} />
    </div>
  );
}

/** At its start or its end, once it is there. */
export function focusWords(root: ParentNode | null, selector: string, at: "start" | "end" = "end", tries = 30): void {
  const step = () => {
    const el = root?.querySelector<HTMLElement & { editor?: Editor }>(`${selector} .ProseMirror`);
    if (el) {
      if (el.editor && !el.editor.isDestroyed) el.editor.commands.focus(at);
      else el.focus();
      return;
    }
    if (--tries > 0) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function PostHead(props: PostHeadProps) {
  const { doc, ctx, onHead } = props;
  const section = postSection(doc, ctx.blog.categories);
  const byline = postBylineHtml(doc, ctx);
  const cover = postCoverHtml(doc, ctx, { wrap: false });
  const press = (event: KeyboardEvent, act: () => void) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      act();
    }
  };
  return (
    <div className="growth-post-lead">
      <style dangerouslySetInnerHTML={{ __html: postStyle(PAGE_CANVAS_SCOPE) }} />
      <div className="gp-wrap gb-head growth-post-head">
        {section ? (
          <span className="gb-section">{section.name}</span>
        ) : (
          <Button type="button" size="xs" variant="ghost" className="growth-post-chrome" onClick={props.onChooseCategory}>
            <Icon name="folder" />
            Choose a category
          </Button>
        )}
        <HeadLine
          value={doc.head.headline}
          label="Headline"
          placeholder="Your headline"
          className="gb-headline growth-post-headline"
          onChange={(headline) => onHead({ headline }, "head:headline")}
          onEnter={() => focusWords(document, ".growth-post-standfirst")}
          onActivate={props.onActivateText}
        />
        <HeadLine
          value={doc.head.standfirst}
          label="Standfirst"
          placeholder="A line under it: what the reader gets from the post"
          className="gb-standfirst growth-post-standfirst"
          onChange={(standfirst) => onHead({ standfirst }, "head:standfirst")}
          onEnter={props.onIntoBlocks}
          onActivate={props.onActivateText}
        />
        <div className="growth-post-byline" role="button" tabIndex={0} aria-label="Byline: who wrote it" onClick={props.onEditByline} onKeyDown={(event) => press(event, props.onEditByline)}>
          {byline ? <div inert dangerouslySetInnerHTML={{ __html: byline }} /> : <p className="growth-post-chrome growth-post-hint">Add who wrote it</p>}
        </div>
      </div>
      {cover ? (
        <div className="gp-wrap">
          <div className="growth-post-cover" role="button" tabIndex={0} data-selected={props.coverSelected || undefined} aria-label="Cover picture: its alt text and caption" onClick={props.onSelectCover} onKeyDown={(event) => press(event, props.onSelectCover)}>
            <div inert dangerouslySetInnerHTML={{ __html: cover }} />
          </div>
        </div>
      ) : (
        <div className="gp-wrap">
          <div className="growth-page-empty growth-post-chrome">
            <Icon name="image" />
            <span>No cover picture yet: lists and link cards show it</span>
            <Button type="button" size="sm" onClick={props.onChooseCover}>
              Choose a cover
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
