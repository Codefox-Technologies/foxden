import Link from "next/link";
import { Fragment, type ReactNode } from "react";

/**
 * The CRM Copilot's replies, drawn safely: the little markdown the prompt asks
 * for (paragraphs, bullet and numbered lists, **bold**, `code` and
 * `[label](/path)` links) and nothing else.
 *
 * Every piece of text becomes a React text node, so nothing in a reply (the
 * model's words, or a note's words it quoted) is ever read as HTML. A link is
 * drawn only when it goes somewhere inside Fennec; anything else, a
 * `javascript:` URL or another site included, is shown as its label alone.
 */

type Inline =
  | { kind: "text"; text: string }
  | { kind: "bold"; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "link"; label: string; href: string };

type Block =
  | { kind: "p"; lines: string[] }
  | { kind: "heading"; text: string }
  | { kind: "ul" | "ol"; items: string[] };

const INSIDE = /^\/(?![/\\])[A-Za-z0-9\-._~/?#[\]@!$&()*+,;=%]*$/;
const ACTS = /^\/(?:api|oauth)(?:[/?#]|$)/i;
// The browser resolves these, so `/leads/../api/x` would be /api/x.
const DOT_SEGMENT = /\/(?:\.|%2e){1,2}(?:[/?#]|$)/i;

/**
 * A page inside this app (`/leads/lead_1?tab=notes`), or null. Never another
 * origin, and never an endpoint under /api or /oauth: following one of those
 * acts (connects a mailbox, unsubscribes, starts a sign-in or grants an MCP
 * client) rather than shows a record, so a reply cannot dress one up as a link.
 */
export function safeHref(href: string): string | null {
  return INSIDE.test(href) && !ACTS.test(href) && !DOT_SEGMENT.test(href) ? href : null;
}

// A link target may hold one level of brackets, as `javascript:alert(1)` does,
// so the whole of it is judged rather than the part before its first ")".
const TOKEN = /\*\*(.+?)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let at = 0;
  for (const match of text.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    if (index > at) out.push({ kind: "text", text: text.slice(at, index) });
    const [whole, bold, code, label, href] = match;
    if (bold !== undefined) out.push({ kind: "bold", children: parseInline(bold) });
    else if (code !== undefined) out.push({ kind: "code", text: code });
    else if (label !== undefined && href !== undefined) {
      const safe = safeHref(href);
      out.push(safe ? { kind: "link", label, href: safe } : { kind: "text", text: label });
    } else out.push({ kind: "text", text: whole });
    at = index + whole.length;
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out;
}

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;

export function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const last = blocks[blocks.length - 1];
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    const heading = HEADING.exec(line);
    if (!line.trim()) {
      // A blank line ends a paragraph; a list carries on until something else starts.
      if (last?.kind === "p") blocks.push({ kind: "p", lines: [] });
    } else if (bullet || numbered) {
      const kind = bullet ? "ul" : "ol";
      const item = (bullet ?? numbered)![1]!;
      if (last?.kind === kind) last.items.push(item);
      else blocks.push({ kind, items: [item] });
    } else if (heading) {
      blocks.push({ kind: "heading", text: heading[1]! });
    } else if (last?.kind === "p") {
      last.lines.push(line.trim());
    } else {
      blocks.push({ kind: "p", lines: [line.trim()] });
    }
  }
  return blocks.filter((b) => b.kind !== "p" || b.lines.length > 0);
}

/**
 * A reply as a screen reader should hear it: the words, without the marks.
 * The link shape is TOKEN's, which runs in linear time: one with a run on each
 * side of an optional group took seconds on a reply full of `[a](`.
 */
export function plainText(text: string): string {
  return text
    .replace(/\[([^\]\n]+)\]\((?:[^()\s]|\([^()\s]*\))*\)/g, "$1")
    .replace(/\*\*|`/g, "")
    .replace(/^\s*(?:[-*•]|\d+[.)]|#{1,6})\s+/gm, "");
}

const LINK = "font-medium text-accent-700 underline decoration-accent-300 underline-offset-2 hover:text-accent-800 dark:text-accent-300";

function inlineNodes(nodes: Inline[], key = ""): ReactNode[] {
  return nodes.map((node, i) => {
    const k = `${key}${i}`;
    switch (node.kind) {
      case "text":
        return node.text;
      case "bold":
        return (
          <strong key={k} className="font-semibold text-foreground">
            {inlineNodes(node.children, `${k}.`)}
          </strong>
        );
      case "code":
        return (
          <code key={k} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
            {node.text}
          </code>
        );
      case "link":
        return (
          <Link key={k} href={node.href} className={LINK}>
            {node.label}
          </Link>
        );
    }
  });
}

export function CopilotMarkdown({ text }: { text: string }) {
  return (
    <div className="space-y-2 text-sm leading-relaxed break-words">
      {parseBlocks(text).map((block, i) => {
        if (block.kind === "heading") {
          return (
            <p key={i} className="font-semibold text-foreground">
              {inlineNodes(parseInline(block.text))}
            </p>
          );
        }
        if (block.kind === "p") {
          return (
            <p key={i}>
              {block.lines.map((line, j) => (
                <Fragment key={j}>
                  {j > 0 ? <br /> : null}
                  {inlineNodes(parseInline(line))}
                </Fragment>
              ))}
            </p>
          );
        }
        const List = block.kind;
        return (
          <List key={i} className={List === "ul" ? "list-disc space-y-1 pl-5" : "list-decimal space-y-1 pl-5"}>
            {block.items.map((item, j) => (
              <li key={j}>{inlineNodes(parseInline(item))}</li>
            ))}
          </List>
        );
      })}
    </div>
  );
}
