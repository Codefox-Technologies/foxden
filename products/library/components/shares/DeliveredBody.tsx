"use client";

import { DOMSerializer } from "@tiptap/pm/model";
import { useEffect, useRef } from "react";
import { schema } from "@/lib/doc/codec";
import editor from "@/components/editor/PageEditor.module.css";

/**
 * A delivered doc (lib/outsiders/render.ts's JSON), drawn with the codec schema's own DOM rules as the
 * page body is, wearing the editor's prose. It holds no link and no image but its own, so nothing here
 * follows a click or loads from anywhere else.
 */
export function DeliveredBody({ doc, titleRepeated }: { doc: unknown; /** Its first heading repeats the title drawn over it and is hidden (a room's item): the headings under it then say one level up, so none is skipped. */ titleRepeated?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.replaceChildren(DOMSerializer.fromSchema(schema).serializeFragment(schema.nodeFromJSON(doc).content));
    if (!titleRepeated) return;
    // The elements stay as they are drawn and counted (a room's reading report counts the blocks); only the level read out changes.
    for (const heading of ref.current?.querySelectorAll("h3, h4, h5, h6") ?? []) heading.setAttribute("aria-level", String(Number(heading.tagName[1]) - 1));
  }, [doc, titleRepeated]);
  return <div ref={ref} className={`lib-doc lib-delivered ${editor.prose}`} data-empty="This page is empty." aria-label="Shared page" role="document" />;
}
