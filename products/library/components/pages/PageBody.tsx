"use client";

import { DOMSerializer } from "@tiptap/pm/model";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { markdownToDoc, schema } from "@/lib/doc/codec";
import { saysTitleAgain } from "@/lib/editor/repeats-title";
import editor from "@/components/editor/PageEditor.module.css";
import { RecordCard } from "@/components/suite/RecordCard";
import { linkWords } from "@/lib/pages/properties";
import { closedLink, mayNameRecord, paintSuiteLink, SuiteLinks, suiteSourceFor, type RecordView } from "@/components/suite/SuiteLink";
import { followPageLink, pageAddress, pageLinkHref } from "@/lib/links/href";

/**
 * In the browser because the schema's DOM rules want a DOM. With `linksFrom` (the page it is), a
 * `[[link]]` is followed as in the editor. `closed` are its links to pages the reader may not open, said
 * as that and never by the page's name.
 */
/** A table wider than its column scrolls sideways (page.css), so the keyboard can reach and scroll it too. */
export function focusWideTables(root: HTMLElement): void {
  for (const table of root.querySelectorAll<HTMLElement>("table")) if (table.scrollWidth > table.clientWidth) table.tabIndex = 0;
}

export function PageBody({ markdown, empty = "This page is empty.", linksFrom, closed, title }: { markdown: string; empty?: string; linksFrom?: string; closed?: readonly string[]; /** The page's title, drawn above this body: a first heading that only says it again is hidden (lib/editor/repeats-title.ts). */ title?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const shut = JSON.stringify(closed ?? []);
  const links = useMemo(() => (linksFrom ? new SuiteLinks(suiteSourceFor(linksFrom), new Set(JSON.parse(shut) as string[])) : null), [linksFrom, shut]);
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
    for (const a of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      const address = pageAddress(a.getAttribute("href")!);
      if (!address || !links.isClosed(address)) continue;
      a.replaceWith(closedLink());
    }
    const shutTargets = new Set(JSON.parse(shut) as string[]);
    if (shutTargets.size) for (const value of root.querySelectorAll(".lib-frontmatter :is(dd, code)")) value.textContent = linkWords(value.textContent ?? "", shutTargets);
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
