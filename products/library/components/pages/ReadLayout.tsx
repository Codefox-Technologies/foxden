"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/packages/brand/react/icons";
import { Tooltip } from "@/packages/brand/react/Popover";
import { readChoice, writeChoice } from "@/packages/brand/react/storage";

const KEY = "library:page-details";

const Details = createContext<{ open: boolean; toggle: () => void } | null>(null);

const fullKey = (pageId: string) => `library:full-width:${pageId}`;

const Frame = createContext<{ column: boolean; full: boolean; setFull: (full: boolean) => void; setDocked: (docked: boolean) => void } | null>(null);

/**
 * `data-full` (the reader widened this page's column) and `data-docked` (the details stand beside the
 * column) are read by the CSS. Docked starts as the server guessed it and then follows the details.
 */
export function PageFrame({ pageId, column, docked: guessed, className, children }: { pageId: string; column: boolean; docked: boolean; className: string; children: ReactNode }) {
  const [full, setFullState] = useState(false);
  const [docked, setDocked] = useState(guessed);
  useEffect(() => setFullState(readChoice(fullKey(pageId), ["on"]) === "on"), [pageId]);
  const setFull = (on: boolean) => {
    writeChoice(fullKey(pageId), on ? "on" : null);
    setFullState(on);
  };
  return (
    <Frame.Provider value={{ column, full, setFull, setDocked }}>
      <div className={className} data-col={column ? "doc" : undefined} data-full={full ? "" : undefined} data-docked={docked ? "" : undefined}>
        {children}
      </div>
    </Frame.Provider>
  );
}

export function useFullWidth(): { full: boolean; setFull: (full: boolean) => void } | null {
  const frame = useContext(Frame);
  return frame?.column ? { full: frame.full, setFull: frame.setFull } : null;
}

function detailsShown(read: HTMLElement): boolean {
  const aside = read.querySelector<HTMLElement>(":scope > .lib-read-aside");
  if (!aside) return false;
  const filled = [...aside.children].some((part) => part.childNodes.length > 0);
  const comments = (aside.querySelector(".lib-read-comments")?.childNodes.length ?? 0) > 0;
  return filled && (read.dataset.aside === "open" || comments);
}

/**
 * The details open where the page has connections to show, until the reader chooses, which this browser
 * then remembers for every page. The switch is in the page's own bar (`DetailsToggle`); a page with no bar
 * (`ownToggle`) keeps it over the sheet.
 */
export function ReadLayout({ defaultOpen, ownToggle = false, inside = false, children }: { defaultOpen: boolean; ownToggle?: boolean; /** The page holds pages, listed under it: its sheet is then only as tall as its text. */ inside?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const ref = useRef<HTMLDivElement>(null);
  const setDocked = useContext(Frame)?.setDocked;
  // The frame follows the details: their switch, and what fills or empties them (the outline as the text is read,
  // comments opened into their column).
  useEffect(() => {
    const read = ref.current;
    if (!read || !setDocked) return;
    const mark = () => setDocked(detailsShown(read));
    mark();
    const watched = new MutationObserver(mark);
    watched.observe(read, { attributes: true, attributeFilter: ["data-aside"] });
    const aside = read.querySelector(":scope > .lib-read-aside");
    if (aside) watched.observe(aside, { childList: true, subtree: true });
    return () => watched.disconnect();
  }, [setDocked]);
  useEffect(() => {
    const chosen = readChoice(KEY, ["open", "closed"]);
    if (chosen) setOpen(chosen === "open");
  }, []);
  const toggle = () => {
    writeChoice(KEY, open ? "closed" : "open");
    setOpen(!open);
  };
  return (
    <Details.Provider value={{ open, toggle }}>
      <div ref={ref} className="lib-read" data-aside={open ? "open" : "closed"} data-inside={inside ? "" : undefined}>
        {ownToggle && (
          <div className="lib-read-toggle">
            <DetailsToggle />
          </div>
        )}
        {children}
      </div>
    </Details.Provider>
  );
}

export function DetailsToggle() {
  const details = useContext(Details);
  if (!details) return null;
  return (
    <Tooltip content={details.open ? "Hide the outline and connections" : "Show the outline and connections"}>
      <button type="button" className="fx-editor-tool" data-details-toggle aria-label="Details" aria-expanded={details.open} onClick={details.toggle}>
        <Icon name="panel-right" />
      </button>
    </Tooltip>
  );
}
