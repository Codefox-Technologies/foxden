import { Fragment, type ReactNode } from "react";

const INLINE_TOKEN = /(!\[[^\]]*\]\([^)]*\)|\[[^\]]+\]\([^)]*\)|`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|_[^_]+_)/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;

  for (const match of text.matchAll(INLINE_TOKEN)) {
    const index = match.index;
    const token = match[0];
    if (index > cursor) nodes.push(text.slice(cursor, index));

    const key = `${keyPrefix}-${index}`;
    if (token.startsWith("![")) {
      // Images are not part of the allow-list, including their alt text.
    } else if (token.startsWith("[")) {
      const close = token.indexOf("](");
      const label = token.slice(1, close);
      const url = token.slice(close + 2, -1);
      nodes.push(<Fragment key={key}>{renderInline(label, `${key}-label`)} ({url})</Fragment>);
    } else if (token.startsWith("`")) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**") || token.startsWith("__")) {
      nodes.push(<strong key={key}>{renderInline(token.slice(2, -2), `${key}-strong`)}</strong>);
    } else {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), `${key}-em`)}</em>);
    }

    cursor = index + token.length;
  }

  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function renderLines(lines: string[], keyPrefix: string): ReactNode[] {
  return lines.flatMap((line, index) => [
    ...(index === 0 ? [] : [<br key={`${keyPrefix}-br-${index}`} />]),
    ...renderInline(line, `${keyPrefix}-line-${index}`),
  ]);
}

/** Render untrusted Markdown through a deliberately small structural allow-list. */
export function renderSafeMarkdown(md: string): ReactNode {
  const blocks: ReactNode[] = [];
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let index = 0;

  while (index < lines.length) {
    if (lines[index].trim() === "") {
      index += 1;
      continue;
    }

    const heading = /^#\s+(.+)$/.exec(lines[index]);
    if (heading) {
      blocks.push(<h2 key={`heading-${index}`}>{renderInline(heading[1], `heading-${index}`)}</h2>);
      index += 1;
      continue;
    }

    if (/^[-*+]\s+(.+)$/.test(lines[index])) {
      const items: ReactNode[] = [];
      while (index < lines.length) {
        const item = /^[-*+]\s+(.+)$/.exec(lines[index]);
        if (!item) break;
        items.push(<li key={`item-${index}`}>{renderInline(item[1], `item-${index}`)}</li>);
        index += 1;
      }
      blocks.push(<ul key={`list-${index}`}>{items}</ul>);
      continue;
    }

    const paragraphStart = index;
    const paragraph: string[] = [];
    while (
      index < lines.length
      && lines[index].trim() !== ""
      && !/^#\s+(.+)$/.test(lines[index])
      && !/^[-*+]\s+(.+)$/.test(lines[index])
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    blocks.push(<p key={`paragraph-${paragraphStart}`}>{renderLines(paragraph, `paragraph-${paragraphStart}`)}</p>);
  }

  return <>{blocks}</>;
}
