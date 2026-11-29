"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Icon } from "@/packages/brand/react/icons";
import { Tooltip } from "@/packages/brand/react/Popover";
import { readChoice, writeChoice } from "@/packages/brand/react/storage";

const KEY = "library:page-details";

const Details = createContext<{ open: boolean; toggle: () => void } | null>(null);

/**
 * A doc's screen (owner: the document sat small on the left with its connections as large beside it):
 * the document is the screen, a sheet at a reading width in the middle, and what the page says about itself (its
 * outline, its connections, what links here) is a panel beside it that the reader opens and closes. It starts open
 * where the page has connections to show and closed where it has none, until the reader chooses, which this browser
 * then remembers for every page. The switch is the last thing in the page's own bar (`DetailsToggle`, which the live
 * page draws there); a page with no bar (`ownToggle`: a mirrored page, read as saved) keeps it over the sheet.
 */
export function ReadLayout({ defaultOpen, ownToggle = false, inside = false, children }: { defaultOpen: boolean; ownToggle?: boolean; /** The page holds pages, listed under it: its sheet is then only as tall as its text. */ inside?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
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
      <div className="lib-read" data-aside={open ? "open" : "closed"} data-inside={inside ? "" : undefined}>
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

/** Opens and closes the details beside the page; nothing outside a `ReadLayout` (a folder's own text). */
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
