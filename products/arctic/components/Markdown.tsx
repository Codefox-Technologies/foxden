import { Fragment } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { inlineTokens, parseBlocks, type Block, type ListItem } from "@/lib/markdown-blocks";
import { RemovePart } from "./RemovePart";

/** Renders the owner's remove control for one source line, or nothing. */
type RemoveSlot = ((line: number | undefined) => React.ReactNode) | null;

/**
 * Dependency-free markdown renderer for AI notes. Parsing lives in
 * lib/markdown-blocks (pure, tested); this file is presentation only:
 * headings, nested/ordered/task lists, pipe tables, quotes, dividers,
 * inline bold/italic/code.
 */
function renderInline(text: string, key: string) {
  return inlineTokens(text).map((t, i) => {
    if (t.type === "bold")
      return (
        <strong key={`${key}-${i}`} className="font-semibold text-foreground">
          {t.text}
        </strong>
      );
    if (t.type === "em")
      return (
        <em key={`${key}-${i}`} className="text-muted">
          {t.text}
        </em>
      );
    if (t.type === "code")
      return (
        <code
          key={`${key}-${i}`}
          className="rounded bg-surface-2 px-1 py-px font-mono text-xs text-foreground/90"
        >
          {t.text}
        </code>
      );
    return <Fragment key={`${key}-${i}`}>{t.text}</Fragment>;
  });
}

function Marker({ item, ordinal }: { item: ListItem; ordinal: number | null }) {
  if (item.task) {
    return (
      <span
        className={cn(
          "mt-[3px] flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-[4px] border",
          item.task === "done" ? "border-accent/60 bg-accent-soft text-accent" : "border-border",
        )}
        aria-label={item.task === "done" ? "Done" : "To do"}
      >
        {item.task === "done" && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
      </span>
    );
  }
  if (ordinal !== null) {
    return (
      <span className="w-4 shrink-0 text-right text-xs font-medium leading-relaxed text-accent-ink">
        {ordinal}.
      </span>
    );
  }
  return (
    <span
      className={cn(
        "mt-[7px] h-1 w-1 shrink-0 rounded-full",
        item.indent > 0 ? "bg-accent/40" : "bg-accent",
      )}
    />
  );
}

function List({
  ordered,
  items,
  keyBase,
  rm,
}: {
  ordered: boolean;
  items: ListItem[];
  keyBase: string;
  rm: RemoveSlot;
}) {
  let n = 0;
  return (
    <ul className="my-2 space-y-1.5 pl-1">
      {items.map((it, i) => {
        const ordinal = ordered && it.indent === 0 ? ++n : null;
        return (
          <li
            key={i}
            className={cn(
              "group/line flex gap-2 text-sm leading-relaxed text-foreground/90",
              it.indent > 0 && "ml-5 text-sm",
            )}
          >
            <Marker item={it} ordinal={ordinal} />
            <span className={cn(it.task === "done" && "text-muted line-through")}>
              {renderInline(it.text, `${keyBase}-${i}`)}
            </span>
            {rm?.(it.line)}
          </li>
        );
      })}
    </ul>
  );
}

function renderBlock(b: Block, key: number, rm: RemoveSlot): React.ReactNode {
  switch (b.type) {
    case "heading": {
      // Sentence-case at every level. Uppercase-tracked H2/H3 headings on
      // AI-generated notes stacked into a wall of tiny eyebrows — the exact
      // "eyebrow on every section" AI scaffold the brand rejects.
      const cls =
        b.level === 1
          ? "mt-5 mb-1.5 text-base font-semibold tracking-tight text-foreground first:mt-0"
          : b.level === 2
            ? "mt-4 mb-1 text-sm font-semibold text-foreground first:mt-0"
            : "mt-3 mb-1 text-xs font-semibold text-muted first:mt-0";
      return (
        <div key={key} className={cn("group/line", cls)}>
          {renderInline(b.text, `h-${key}`)}
          {rm && <> {rm(b.line)}</>}
        </div>
      );
    }
    case "hr":
      return <hr key={key} className="my-4 border-border" />;
    case "list":
      return <List key={key} ordered={b.ordered} items={b.items} keyBase={`l-${key}`} rm={rm} />;
    case "quote":
      return (
        <blockquote
          key={key}
          className="my-3 border-l-2 border-accent/40 bg-accent-soft/40 px-3 py-2 text-sm italic text-muted"
        >
          {b.lines.map((l, i) => (
            <div key={i}>{renderInline(l, `q-${key}-${i}`)}</div>
          ))}
        </blockquote>
      );
    case "table":
      return (
        <div key={key} className="my-3 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                {b.header.map((h, i) => (
                  <th
                    key={i}
                    className="border-b border-border pb-1.5 pr-4 text-left font-semibold text-foreground"
                  >
                    {renderInline(h, `th-${key}-${i}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td
                      key={ci}
                      className="border-b border-border/40 py-1.5 pr-4 align-top leading-relaxed text-foreground/90"
                    >
                      {renderInline(cell, `td-${key}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "p":
      return (
        <p key={key} className="group/line my-2 text-sm leading-relaxed text-foreground/90">
          {renderInline(b.text, `p-${key}`)}
          {rm && <> {rm(b.line)}</>}
        </p>
      );
  }
}

/**
 * `onRemoveLine` (the owner's beta redaction) adds a hover-revealed remove
 * control to each heading, paragraph and list item, handing back the source
 * line index and that line's raw text — the pair the server checks before it
 * deletes anything. Without it the output is exactly what it always was.
 */
export function Markdown({
  source,
  onRemoveLine,
}: {
  source: string;
  onRemoveLine?: (line: number, text: string) => Promise<void>;
}) {
  const rawLines = onRemoveLine ? source.split("\n") : [];
  const rm: RemoveSlot = onRemoveLine
    ? (line) =>
        line === undefined ? null : (
          <RemovePart
            label="this line"
            revealClass="group-hover/line:opacity-100"
            onRemove={() => onRemoveLine(line, rawLines[line].trimEnd())}
          />
        )
    : null;
  return <div>{parseBlocks(source, { lines: !!onRemoveLine }).map((b, i) => renderBlock(b, i, rm))}</div>;
}
