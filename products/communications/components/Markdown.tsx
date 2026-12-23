import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
// The extension is named: packages/brand/react also holds markdown.ts, and on a filesystem that
// ignores case (macOS, Windows) the bare name resolves to that file.
import { createMarkdown } from "@/packages/brand/react/Markdown.tsx";
import type { MessageView } from "@/lib/domain/types";

/**
 * `incoming` stays plain: a visitor did not write markdown, and these are the only bodies a stranger controls
 * (a bare URL would become a link an operator can click).
 */

/** The suite's renderer, bound to this app's react-markdown (knowledge text uses it bare). */
export const MarkdownText = createMarkdown(ReactMarkdown, remarkGfm);

/** Authored bodies — staff replies, notes, agent drafts — are markdown; a visitor's own words are not. */
export function rendersMarkdown(kind: MessageView["kind"]): boolean {
  return kind !== "incoming";
}

export function Markdown({ body, className }: { body: string; className?: string }) {
  return (
    <MarkdownText className={className ? `${className} message-markdown` : "message-markdown"} remarkPlugins={[remarkBreaks]}>
      {body}
    </MarkdownText>
  );
}
