"use client";

import { useEffect, useReducer, useState } from "react";
import type { Editor } from "@tiptap/core";
import { Button } from "@/packages/brand/react/controls";
import { EditorToolbar, type EditorTool } from "@/packages/brand/react/Editor";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Popover, PopoverContent, PopoverTrigger } from "@/packages/brand/react/Popover";
import { Select } from "@/packages/brand/react/controls";
import { LIMITS, MERGE_FIELDS, type MergeFieldName } from "@/lib/design/document";
import { commandsFor, insertMergeField, type RichKind } from "./RichText";

/** A heading has none: it is the email's own type. */
const TOOLS: Record<RichKind, readonly EditorTool[]> = {
  rich: ["bold", "italic", "underline", "|", "bulletList", "orderedList", "|", "link"],
  quote: ["bold", "italic", "underline", "|", "link"],
  line: [],
};

const FALLBACK: Record<MergeFieldName, string> = { first_name: "there", last_name: "", company: "your team", email: "you", attribute: "", booking_link: MERGE_FIELDS.booking_link.example };

/** A value that names something beside the field: `attribute:<key>`, `booking_link:<person id>`. */
const KEYED = ["attribute", "booking_link"] as const;
const keyedOf = (value: string) => KEYED.find((name) => value.startsWith(`${name}:`));

/** It acts on whichever text last had the keyboard, and follows that text's selection. */
export function FormatBar({ editor, kind, attributeKeys, bookingPeople = [], merge = true }: { editor: Editor | null; kind: RichKind | null; attributeKeys: readonly string[]; bookingPeople?: ReadonlyArray<{ id: string; name: string }>; merge?: boolean }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!editor) return;
    editor.on("transaction", redraw);
    editor.on("focus", redraw);
    return () => {
      editor.off("transaction", redraw);
      editor.off("focus", redraw);
    };
  }, [editor]);
  const live = editor && !editor.isDestroyed ? editor : null;
  const tools = kind ? TOOLS[kind] : TOOLS.rich;
  return (
    <div className="growth-format-bar" role="group" aria-label="Text">
      <EditorToolbar commands={commandsFor(live)} tools={tools.length ? tools : TOOLS.rich} disabled={!live || tools.length === 0} label="Formatting" />
      {/* A text without merge fields (a web page's, RichText's `merge` false) has none to insert. */}
      {!merge || (live && !live.schema.nodes.mergeField) ? null : <MergeFieldButton editor={live} attributeKeys={attributeKeys} bookingPeople={bookingPeople} />}
      <span className="growth-muted growth-format-hint">{live ? (kind === "line" ? "Headings take plain words." : "") : "Select some text to format it."}</span>
    </div>
  );
}

function MergeFieldButton({ editor, attributeKeys, bookingPeople }: { editor: Editor | null; attributeKeys: readonly string[]; bookingPeople: ReadonlyArray<{ id: string; name: string }> }) {
  const [open, setOpen] = useState(false);
  const [field, setField] = useState<string>("first_name");
  const [fallback, setFallback] = useState(FALLBACK.first_name);
  const choose = (value: string) => {
    setField(value);
    setFallback(FALLBACK[keyedOf(value) ?? (value as MergeFieldName)]);
  };
  // A booking link is a link, not a value: the second field is the words a reader clicks.
  const booking = keyedOf(field) === "booking_link";
  const insert = () => {
    if (!editor || !fallback.trim()) return;
    const keyed = keyedOf(field);
    const [name, key] = keyed ? ([keyed, field.slice(keyed.length + 1)] as const) : ([field as MergeFieldName, undefined] as const);
    insertMergeField(editor, { field: name, key, fallback: fallback.trim() });
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={(next) => setOpen(next && !!editor)}>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="ghost" disabled={!editor} onMouseDown={(event) => event.preventDefault()}>
          <Icon name="at-sign" />
          Merge field
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Insert a merge field" side="bottom" align="start">
        <form
          className="growth-stack growth-merge-form"
          onSubmit={(event) => {
            event.preventDefault();
            insert();
          }}
        >
          <Field label="Value" hint="Filled in for each contact the email goes to.">
            <Select value={field} onChange={(event) => choose(event.target.value)} data-autofocus="">
              {(Object.keys(MERGE_FIELDS) as MergeFieldName[])
                .filter((name) => !(KEYED as readonly string[]).includes(name))
                .map((name) => (
                  <option key={name} value={name}>
                    {MERGE_FIELDS[name].label}
                  </option>
                ))}
              {attributeKeys.map((key) => (
                <option key={key} value={`attribute:${key}`}>
                  Attribute: {key}
                </option>
              ))}
              {/* Offered only while Arctic is linked (the list is empty otherwise): each reader gets their own link. */}
              {bookingPeople.map((person) => (
                <option key={person.id} value={`booking_link:${person.id}`}>
                  {MERGE_FIELDS.booking_link.label}: {person.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={booking ? "The link's words" : "When a contact has none, write"}
            required
            hint={booking ? "What a reader clicks to open this person's booking page." : 'For a first name, "there" reads well: "Hello there".'}
          >
            <Input value={fallback} maxLength={LIMITS.fallback} onValueChange={setFallback} />
          </Field>
          <Button type="submit" size="sm" variant="primary" disabled={!fallback.trim()}>
            Insert
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
