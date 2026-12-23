"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { useLocale } from "./locale";
import { Popover, PopoverContent } from "./Popover";

/**
 * A part may link, or be an answer a person can change: it opens the picker the product gives it, or calls
 * `onPress`. An answer must break across lines like any words, which a `<button>` cannot do, so it is a span with
 * the button's role and keys.
 * The button that acts on the whole sentence is an ordinary `Button` beside it, never a part. Under reduced motion
 * the count changes without the tick.
 */
export type LinkSentencePart =
  | string
  | {
      /** Where the part leads. */
      href: string;
      /** The part's words, without its count. */
      words: ReactNode;
      /** A figure drawn in bold beside the words. */
      count?: number;
      /** Which side of the words the count sits on; defaults to the start ("7 things wait"). */
      countAt?: "start" | "end";
      /** The part the page shows now (a filter in force): it reads in the accent, marked as current. */
      current?: boolean;
      /** Called on a press, before the link is followed (call `preventDefault` on the event to stay). */
      onClick?: (event: { preventDefault(): void }) => void;
    }
  | LinkSentenceAnswer;

/** An answer in the sentence that a person presses to change. */
export interface LinkSentenceAnswer {
  /** What the part answers ("Who gets it"): read before its words, and the name of its panel. */
  name: string;
  /** The answer as it reads in the sentence, or the ask while there is none ("choose who gets it"). */
  words: ReactNode;
  /** Still to be answered: a dashed underline, a mark, and the words said to a screen reader. */
  needsAnswer?: boolean;
  /** What the press opens, drawn in the library's popover; a function also receives the panel's `close`. */
  picker?: ReactNode | ((close: () => void) => ReactNode);
  /** Called on a press, for a picker the product opens itself. */
  onPress?: () => void;
}

export interface LinkSentenceProps {
  /** The sentence in order: plain strings between the links, punctuation included. */
  parts: readonly LinkSentencePart[];
  /** The element it is drawn as; defaults to a paragraph. */
  as?: "p" | "span";
  /** The register: `lede` (the head band's line, the default) or `body`. */
  size?: "lede" | "body";
  /** Additional classes on the sentence. */
  className?: string;
}

/** A figure that ticks when it goes down. */
function TickingCount({ value }: { value: number }) {
  const last = useRef(value);
  const [ticks, setTicks] = useState(0);
  useEffect(() => {
    if (value < last.current) setTicks((n) => n + 1);
    last.current = value;
  }, [value]);
  // A new key re-mounts the figure, which plays the tick again.
  return <b key={ticks} className={cx("fx-link-sentence-count", ticks > 0 && "fx-link-sentence-tick")}>{value.toLocaleString("en-GB")}</b>;
}

/** What Tab can reach in a panel. */
const REACHABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

/** Puts the focus in the panel as it opens, on its chosen or first control, unless the picker placed it itself. */
function PickerBody({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = body.current;
    if (!node || node.contains(document.activeElement) || node.querySelector("[data-autofocus]")) return;
    (node.querySelector<HTMLElement>("input:checked") ?? node.querySelector<HTMLElement>(REACHABLE))?.focus();
  }, []);
  return <div ref={body} className="fx-link-sentence-picker">{children}</div>;
}

/** A summary sentence whose parts are links, each with an optional figure that ticks when it goes down, or answers a person presses to change. */
export function LinkSentence({ parts, as: Tag = "p", size = "lede", className }: LinkSentenceProps) {
  const m = useLocale().messages.forms;
  const [open, setOpen] = useState<number | null>(null);
  const pressed = useRef<HTMLElement | null>(null);
  const answers = parts.some((part) => typeof part !== "string" && !("href" in part));
  // The panel of the part last opened stays drawn while it closes.
  const [shown, setShown] = useState<number | null>(null);
  const part = shown == null ? undefined : parts[shown];
  const answer = part && typeof part !== "string" && !("href" in part) ? part : undefined;
  const close = () => setOpen(null);
  const press = (i: number, it: LinkSentenceAnswer, node: HTMLElement) => {
    it.onPress?.();
    if (it.picker == null) return;
    pressed.current = node;
    setShown(i);
    setOpen(open === i ? null : i);
  };
  return (
    <>
      <Tag className={cx("fx-link-sentence", className)} data-size={size} data-answers={answers || undefined}>
        {parts.map((part, i) => {
          if (typeof part === "string") return <span key={i}>{part}</span>;
          if (!("href" in part)) {
            return (
              <span
                key={i}
                role="button"
                tabIndex={0}
                className="fx-link-sentence-link fx-link-sentence-answer"
                data-needs={part.needsAnswer || undefined}
                aria-haspopup={part.picker != null ? "dialog" : undefined}
                aria-expanded={part.picker != null ? open === i : undefined}
                onClick={(event) => press(i, part, event.currentTarget)}
                onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  if (!event.repeat) event.currentTarget.click();
                }}
              >
                <span className="fx-sr-only">{part.name}: </span>
                {part.words}
                {/* The word joiner keeps the mark on the last word's line. */}
                {"\u2060"}<Icon className="fx-link-sentence-mark" name={part.needsAnswer ? "alert" : "chevron-down"} size={14} />
                {part.needsAnswer && <span className="fx-sr-only">, {m.needsAnswer}</span>}
              </span>
            );
          }
          const count = part.count == null ? null : <TickingCount value={part.count} />;
          const end = part.countAt === "end";
          return (
            <Link key={i} href={part.href} className="fx-link-sentence-link" aria-current={part.current ? "true" : undefined} onClick={part.onClick}>
              {!end && count}{!end && count ? " " : null}{part.words}{end && count ? " " : null}{end && count}
            </Link>
          );
        })}
      </Tag>
      {answers && (
        <Popover open={open != null} onOpenChange={(next) => { if (!next) close(); }} anchorRef={pressed}>
          <PopoverContent key={shown} aria-label={answer?.name}>
            <PickerBody>{typeof answer?.picker === "function" ? answer.picker(close) : answer?.picker}</PickerBody>
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}
