import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
// The extension is named: packages/brand/react also holds markdown.ts, and on a filesystem that
// ignores case (macOS, Windows) the bare name resolves to that file.
import { createMarkdown } from "@/packages/brand/react/Markdown.tsx";
import type { MessageView } from "@/lib/domain/types";

/**
 * How this product renders an authored body as markdown — in one place, so the staff inbox, the
 * visitor panel and the assistance panel cannot disagree about it.
 *
 * It existed in only one of the three before this. `MessageHistory` rendered markdown when
 * `visitor && kind === "outgoing"`, which is the *visitor's* view of a team reply, so an operator
 * reading the same reply in the inbox — and every agent draft, which is the thing most likely to
 * arrive with a list in it — got the markdown source as plain text. The condition also did double
 * duty with the avatar row, which is why the two are separate now.
 *
 * **Why `incoming` stays plain.** A visitor's message was not written as markdown, so rendering it
 * as markdown changes what they said: `*` becomes emphasis, `#` becomes a heading, and a bare URL
 * in a complaint becomes a link an operator can click. Leaving it as text is both more faithful and
 * the side of the trust boundary to be dull on — the bodies here are the only ones a stranger
 * controls.
 *
 * The rendering itself (GFM, no raw HTML, safe hrefs, a link that leaves the app opening in its own
 * tab with no referrer) is the suite's, `packages/brand/react/Markdown.tsx`. What is this product's
 * is `remark-breaks`, because people type messages with single newlines, and `message-markdown`.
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
