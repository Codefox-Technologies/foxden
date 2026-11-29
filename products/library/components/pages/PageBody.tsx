"use client";

import { DOMSerializer } from "@tiptap/pm/model";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { markdownToDoc, schema } from "@/lib/doc/codec";
import { saysTitleAgain } from "@/lib/editor/repeats-title";
import editor from "@/components/editor/PageEditor.module.css";
import { RecordCard } from "@/components/suite/RecordCard";
import { mayNameRecord, paintSuiteLink, SuiteLinks, suiteSourceFor, type RecordView } from "@/components/suite/SuiteLink";
import { followPageLink, pageLinkHref } from "@/lib/links/href";

/**
 * A version's markdown, read only, drawn through the codec (`lib/doc/codec.ts`) with its schema's own
 * DOM rules, so it draws whatever block set the codec carries. In the browser because the schema's
 * rules want a DOM. The page view draws a page that is not a doc with it, and a clash its incoming side.
 * It wears the editor's prose, so a page reads the same here as in the editor. With `linksFrom` (the
 * page it is), a click on a `[[link]]` follows it, as in the editor, and its links into Fennec, Arctic
 * and Corsac are drawn as the editor draws them (components/suite): a chip whose card opens on a click,
 * the author's text, or an ordinary link, asked for after the page is drawn.
 */
/** A table wider than its column scrolls sideways (page.css), so the keyboard can reach and scroll it too. */
export function focusWideTables(root: HTMLElement): void {
  for (const table of root.querySelectorAll<HTMLElement>("table")) if (table.scrollWidth > table.clientWidth) table.tabIndex = 0;
}

export function PageBody({ markdown, empty = "This page is empty.", linksFrom, title }: { markdown: string; empty?: string; linksFrom?: string; /** The page's title, drawn above this body: a first heading that only says it again is hidden (lib/editor/repeats-title.ts). */ title?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const links = useMemo(() => (linksFrom ? new SuiteLinks(suiteSourceFor(linksFrom)) : null), [linksFrom]);
  const [card, setCard] = useState<{ chip: HTMLElement; view: RecordView } | null>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const doc = markdownToDoc(markdown);
    root.replaceChildren(DOMSerializer.fromSchema(schema).serializeFragment(doc.content));
    // Read under its title, a page that opens by saying the title again does not say it twice.
    const first = doc.firstChild;
    if (title && first?.type.name === "heading" && saysTitleAgain(first.textContent, [title])) root.firstElementChild?.setAttribute("hidden", "");
    focusWideTables(root);
    if (!links) return;
    const hosts = [...root.querySelectorAll<HTMLElement>("[data-page-link]")].filter((el) => mayNameRecord(el.dataset.pageLink ?? ""));
    if (!hosts.length) return;
    const onCard = (chip: HTMLElement, view: RecordView) => setCard((open) => (open?.chip === chip ? null : { chip, view }));
    const paint = () => {
      for (const host of hosts) paintSuiteLink(host, { target: host.dataset.pageLink!, label: host.getAttribute("data-label") }, links.view(host.dataset.pageLink!), { onCard });
    };
    const unsubscribe = links.subscribe(paint);
    paint();
    void links.refresh(hosts.map((h) => h.dataset.pageLink!));
    return unsubscribe;
  }, [markdown, links, title]);
  const follow = (event: MouseEvent<HTMLDivElement>) => {
    const link = (event.target as HTMLElement).closest<HTMLElement>("[data-page-link]");
    // A chip, a link to another product's page and the author's plain text are not page links: their own clicks, or none.
    if (link?.dataset.suite && link.dataset.suite !== "name") return;
    if (link && linksFrom) followPageLink(pageLinkHref(linksFrom, link.dataset.pageLink ?? ""), event.nativeEvent);
  };
  return (
    <>
      <div ref={ref} className={`lib-doc ${editor.prose}`} data-empty={empty} onClick={linksFrom ? follow : undefined} />
      {card && <RecordCard chip={card.chip} view={card.view} onClose={() => setCard(null)} />}
    </>
  );
}
