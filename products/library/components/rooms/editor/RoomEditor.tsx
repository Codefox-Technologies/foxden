"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { formatRelativeTime } from "@codefox/shared/format";
import { IconButton } from "@/packages/brand/react/controls";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Accordion } from "@/packages/brand/react/Navigation";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@/packages/brand/react/Popover";
import { SortableList } from "@/packages/brand/react/SortableList";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { caught } from "../failed";
import { ArtifactIcon, MoreIcon, PlusIcon } from "@/components/icons";
import type { ArrivingFront, FrontItemData, FrontSectionData } from "@/lib/rooms/front-data";
import { possessive } from "@/lib/rooms/possessive";
import { fillNote } from "@/lib/rooms/reader";
import type { PickerSpace } from "@/lib/rooms/picker";
import type { ReferenceSource } from "@/lib/rooms/references/add";
import type { ItemRow } from "@/lib/rooms/screens";
import type { RoomContent } from "@/lib/rooms/whole";
import { removeItemAction, renameRoomAction } from "@/app/(app)/rooms/actions";
import { removeEntryAction, setEntryOpensAction, setItemOpensAction } from "@/app/(app)/rooms/[id]/builder-actions";
import { arrangeAction, discardFrontDraftAction, editorFrameAction, editorReportFrameAction, setFrontPageAction, useFrontDraftAction } from "@/app/(app)/rooms/[id]/front-actions";
import { saveMessageAction } from "@/app/(app)/rooms/[id]/people-actions";
import { ArtifactFrame } from "@/components/artifacts/ArtifactFrame";
import { CopyButton } from "@/packages/brand/react/copy";
import { elementItems, resolveItem, ROOM_ELEMENTS_EXAMPLE } from "@/lib/rooms/elements";
import { AskForm } from "../AskForm";
import { FrontBrand, FrontCredit, FrontGreeting, FrontItem, FrontListHead, FrontNote, FrontSender } from "../front/Front";
import { opensChoices, type OpensStepRef } from "../Opens";
import visitor from "../visitor.module.css";
import { FrontPageDialog } from "./FrontPageDialog";
import { AddPages, AddReference, hasNewer, itemSettingsWords, ItemSettings, PublishNewer } from "./parts";
import { useRoomSide } from "./RoomWork";
import e from "./editor.module.css";

/**
 * A room, built where it is seen (owner). This is the visitor's
 * front page itself, drawn with the parts the visitor's page draws (components/rooms/front/Front.tsx) from what
 * someone who has just arrived is served (lib/rooms/front-data.ts `arrivingFront`), with the editing on it: the
 * name and the welcome message are written in place, pages are added where the list is and dragged into order, a
 * section is named in place, and each item has one quiet menu for the rare things. Someone who may only see the
 * room gets the same page with nothing to press.
 */

export interface RoomEditorProps {
  roomId: string;
  roomName: string;
  manage: boolean;
  /** The room wears this: its accent as CSS variables, and its logo. */
  accent: Record<string, string>;
  /** A brand colour is set for the room (its own, Library's or the company's): what "Design it with AI" may promise. */
  brandColour?: boolean;
  /** The room's space by name: where a page made for the room is saved, said before it is made. */
  spaceName?: string | null;
  logo: { src: string; external: boolean } | null;
  lookName: string | null;
  organisation: string;
  owner: string | null;
  note: string | null;
  front: ArrivingFront;
  rows: ItemRow[];
  content: RoomContent;
  steps: OpensStepRef[];
  sources: ReferenceSource[];
  spaces: PickerSpace[];
  /** Just made: the way to add pages is ready under the cursor. */
  fresh?: boolean;
  /** Just made to be a page of its own design: it opens on designing it. */
  design?: boolean;
  /** The page's `frame-src` guard, for an interactive front page drawn here (lib/artifacts/csp.ts). */
  frameGuard: string;
  /** A custom front page made on this published room and not yet used (lib/rooms/front-design.ts): visitors do not get it. */
  frontDraft?: { pageId: string; title: string } | null;
  /** A custom room (its home is an interactive page a newcomer is served): what its page leaves for the room to draw. Null for any other room. */
  leftOut?: { items: boolean; ask: boolean; /** Whether the page places the room's name, the sender's card and the welcome message. */ name: boolean; sender: boolean; note: boolean; /** What its links name that the room does not hold. */ missing: string[] } | null;
  /** Null when AI can draft a front page here; else why not. */
  aiOff: string | null;
}

const pagesWord = (n: number) => (n === 1 ? "1 page" : `${n} pages`);
const keyOf = (section: string | null) => section?.trim().toLowerCase() || "";

/** The room's name, written where it is read: Enter or leaving the field saves, Escape puts it back. */
function TitleField({ roomId, name }: { roomId: string; name: string }) {
  const [value, setValue] = useState(name);
  const [, start] = useTransition();
  useEffect(() => setValue(name), [name]);
  const save = () => {
    const next = value.replace(/\s+/g, " ").trim();
    if (!next) return setValue(name);
    if (next === name) return;
    start(async () => {
      // A throw (offline, a 500) puts the name back as a refusal does.
      const done = await caught("The name did not change", renameRoomAction(roomId, next));
      if (!done) return setValue(name);
      if (done.error) {
        setValue(name);
        toastError("The name did not change", new Error(done.error));
      }
    });
  };
  // As tall as the name is long: it wraps as the heading a visitor reads does.
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={field}
      className={e.titleInput}
      aria-label="The room's name"
      rows={1}
      value={value}
      maxLength={120}
      autoComplete="off"
      onChange={(event) => setValue(event.currentTarget.value.replace(/\n/g, " "))}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
        if (event.key === "Escape") {
          setValue(name);
          requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur());
        }
      }}
    />
  );
}

/** The welcome message, written on the card people arrive at: saved when the field is left. */
function NoteField({ roomId, note }: { roomId: string; note: string | null }) {
  const saved = note ?? "";
  const [value, setValue] = useState(saved);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setValue(note ?? ""), [note]);
  // The field is as tall as its words, as the paragraph a visitor reads is.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  const save = async () => {
    if (value.trim() === saved.trim()) return;
    setState("saving");
    const done = await caught("The message was not saved", saveMessageAction(roomId, value));
    if (!done) return setState("idle");
    if (done.error) {
      setState("idle");
      return void toastError("The message was not saved", new Error(done.error));
    }
    setState("saved");
    setTimeout(() => setState("idle"), 1600);
  };
  return (
    <div className={e.noteWrap}>
      <textarea
        ref={field}
        id="room-message"
        className={e.noteInput}
        aria-label="Welcome message"
        aria-describedby="room-message-hint"
        rows={1}
        maxLength={2000}
        value={value}
        placeholder="Add a welcome message (optional)"
        onChange={(event) => setValue(event.currentTarget.value)}
        onBlur={() => void save()}
      />
      <span id="room-message-hint" className={e.noteHint} aria-live="polite">
        {state === "saving" ? "Saving…" : state === "saved" ? "Saved" : value.includes("{") ? "" : "{first name} puts in each person's own name."}
      </span>
    </div>
  );
}

/** A section's heading, named in place. Blank takes the heading off. */
function HeadingField({ heading, placeholder, onSave, autoFocus }: { heading: string; placeholder: string; onSave: (next: string) => void; autoFocus?: boolean }) {
  const [value, setValue] = useState(heading);
  useEffect(() => setValue(heading), [heading]);
  return (
    <input
      className={e.headingInput}
      aria-label={heading ? `Section heading: ${heading}` : "Section heading"}
      value={value}
      placeholder={placeholder}
      maxLength={80}
      autoComplete="off"
      autoFocus={autoFocus}
      size={Math.max(4, Math.min(48, (value || placeholder).length))}
      onChange={(event) => setValue(event.currentTarget.value)}
      onBlur={() => value.trim() !== heading.trim() && onSave(value.trim())}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          setValue(heading);
          requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur());
        }
      }}
    />
  );
}

/** Asks one name: a new section's heading. */
function NameDialog({ ask, onClose }: { ask: { title: string; hint: string; done: (name: string) => void } | null; onClose: () => void }) {
  const [name, setName] = useState("");
  useEffect(() => setName(""), [ask]);
  const done = () => {
    if (!name.trim() || !ask) return;
    ask.done(name.trim());
    onClose();
  };
  return (
    <Dialog open={!!ask} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>{ask?.title ?? "New section"}</DialogTitle>
        <DialogDescription>{ask?.hint ?? ""}</DialogDescription>
        <Field label="Heading">
          <Input value={name} onValueChange={setName} maxLength={80} autoComplete="off" data-autofocus="" placeholder="Such as Pricing" onKeyDown={(event) => event.key === "Enter" && done()} />
        </Field>
        <DialogFooter>
          <DialogClose className="fx-btn">Cancel</DialogClose>
          <button type="button" className="fx-btn fx-btn-primary" disabled={!name.trim()} onClick={done}>
            Add section
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The list as the editor holds it: one flat run of rows, a heading and then the pages under it, so a page dragged
 * (or moved with Alt and the arrows) past a heading has changed section, and a heading moved takes the line between
 * two sections with it. What is saved is read back off the run: its order, and for each page the heading above it.
 */
type Line =
  | { kind: "head"; id: string; label: string; /** The owner's heading; null for "Also in this room", the pages given none under a headed section. */ section: string | null; heading: string }
  | { kind: "item"; id: string; label: string; item: FrontItemData; locked: boolean };

const headId = (section: string | null) => `head:${keyOf(section) || "__rest"}`;

export function RoomEditor({ roomId, roomName, manage, accent, brandColour = false, spaceName = null, logo, lookName, organisation, owner, note, front, rows, content, steps, sources, spaces, fresh = false, design = false, frameGuard, aiOff, frontDraft = null, leftOut = null }: RoomEditorProps) {
  const confirm = useConfirm();
  const [, start] = useTransition();
  const keepsUp = content.keepsUp;
  const rowOf = useMemo(() => new Map(rows.map((r) => [r.item.id, r])), [rows]);
  const living = useMemo(() => new Map(keepsUp ? content.entries.map((w) => [w.id, w]) : []), [keepsUp, content.entries]);
  const entryOf = (id: string) => content.entries.find((w) => w.id === rowOf.get(id)?.item.entryId) ?? null;
  const follows = (id: string) => {
    const came = entryOf(id);
    return !!came && living.has(came.id);
  };

  /** The served sections as rows, then the headings named here that hold nothing yet. */
  const linesOf = (sections: readonly FrontSectionData[], empty: readonly string[]): Line[] => {
    const out: Line[] = [];
    for (const s of sections) {
      if (s.heading) out.push({ kind: "head", id: headId(s.section), label: `the heading ${s.heading}`, section: s.section, heading: s.heading });
      for (const item of s.items) out.push({ kind: "item", id: item.id, label: item.title, item, locked: follows(item.id) });
    }
    const have = new Set(sections.map((s) => keyOf(s.section)));
    for (const name of empty) if (!have.has(keyOf(name))) out.push({ kind: "head", id: headId(name), label: `the heading ${name}`, section: name, heading: name });
    return out;
  };
  const [lines, setLines] = useState<Line[]>(() => linesOf(front.sections, []));
  // What the server now serves, keeping the headings named here that still hold nothing.
  useEffect(() => {
    setLines((was) => linesOf(front.sections, emptyHeads(was)));
    // The served list is the one thing that redraws it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [front.sections, rows]);

  const [adding, setAdding] = useState<{ section: string | null } | null>(null);
  const [document, setDocument] = useState(false);
  const [settings, setSettings] = useState<string | null>(null);
  const [newer, setNewer] = useState<string | null>(null);
  const [naming, setNaming] = useState<{ title: string; hint: string; done: (name: string) => void } | null>(null);
  const [custom, setCustom] = useState(design && manage);
  const [help, setHelp] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const newSection = () => setNaming({ title: "New section", hint: "A heading to group pages under. Drag pages under it, or add pages to it.", done: addSection });
  // The rare things, asked for from Settings (RoomMore): a section, a signed document, a page of its own design, or the list again.
  const asked = useRoomSide()?.option ?? null;
  const answered = useRef(asked?.n ?? 0);
  useEffect(() => {
    if (!asked || asked.n === answered.current || !manage) return;
    answered.current = asked.n;
    if (asked.what === "section") newSection();
    else if (asked.what === "document") setDocument(true);
    else if (asked.what === "design") setCustom(true);
    else void standard();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- answers each ask once
  }, [asked]);
  useEffect(() => {
    if (fresh && manage) addButton.current?.focus();
  }, [fresh, manage]);

  const sectionAt = sectionsOf(lines);
  const headings = lines.filter((l): l is Extract<Line, { kind: "head" }> => l.kind === "head" && !!l.section).map((l) => l.section!);
  const total = lines.filter((l) => l.kind === "item").length;
  const countUnder = (id: string) => {
    const at = lines.findIndex((l) => l.id === id);
    let n = 0;
    for (let i = at + 1; i < lines.length && lines[i]!.kind === "item"; i++) n++;
    return n;
  };
  const withdrawn = rows.filter((r) => r.item.withdrawnAt);
  /** Some pages are ordered by hand and some follow their space: each that follows says so in its row. */
  const mixedOrder = lines.some((l) => l.kind === "item" && l.locked) && lines.some((l) => l.kind === "item" && !l.locked);

  /** Whether `call` did it: a refusal and a throw (offline, a 500) are both said in a toast titled `title`. */
  const did = async (title: string, call: Promise<{ error?: string }>) => {
    const done = await caught(title, call);
    if (done?.error) toastError(title, new Error(done.error));
    return !!done && !done.error;
  };

  /**
   * Saves what the list now shows: its order (item by item, or, where whole spaces and folders keep up, they and the
   * pages added alone) and each page's heading where that changed. A refusal puts the list back.
   */
  const persist = (given: Line[], said?: string) => {
    const was = lines;
    // "Also in this room" with nothing left under it is not a heading anyone named: it goes.
    const next = given.filter((l, i) => !(l.kind === "head" && l.section === null && given[i + 1]?.kind !== "item"));
    setLines(next);
    const before = sectionsOf(was);
    const after = sectionsOf(next);
    const sections = next.flatMap((l) => (l.kind === "item" && keyOf(after.get(l.id) ?? null) !== keyOf(before.get(l.id) ?? null) ? [{ itemId: l.id, section: after.get(l.id) ?? "" }] : []));
    // A heading renamed keeps its pages: they take the new spelling.
    for (const l of next) if (l.kind === "item" && (after.get(l.id) ?? null) !== (before.get(l.id) ?? null) && !sections.some((s) => s.itemId === l.id)) sections.push({ itemId: l.id, section: after.get(l.id) ?? "" });
    const shown = next.flatMap((l) => (l.kind === "item" ? [l.id] : []));
    const seen = new Set(shown);
    const rest = rows.map((r) => r.item.id).filter((id) => !seen.has(id));
    let order: string[] = [...shown, ...rest];
    if (living.size) {
      order = [];
      for (const id of [...shown, ...rest]) {
        const entry = rowOf.get(id)?.item.entryId;
        const record = entry && living.has(entry) ? entry : id;
        if (!order.includes(record)) order.push(record);
      }
      for (const id of living.keys()) if (!order.includes(id)) order.push(id);
    }
    const moved = shown.join("\n") !== was.flatMap((l) => (l.kind === "item" ? [l.id] : [])).join("\n");
    if (!moved && !sections.length) return;
    void did("The list did not change", arrangeAction(roomId, { order, whole: living.size > 0, sections })).then((ok) => {
      if (!ok) return setLines(was);
      if (said) toast(said, { tone: "success" });
    });
  };

  /** What a reorder by hand did, said when a page changed section. */
  const reordered = (next: Line[]) => {
    const before = sectionsOf(lines);
    const after = sectionsOf(next);
    const changed = next.filter((l) => l.kind === "item" && keyOf(after.get(l.id) ?? null) !== keyOf(before.get(l.id) ?? null));
    const one = changed.length === 1 ? changed[0]! : null;
    persist(next, one ? (after.get(one.id) ? `${one.label} is under ${after.get(one.id)} now.` : `${one.label} is under no heading now.`) : undefined);
  };

  /** One step up or down, over a heading (into the section beyond it) and over a whole space's pages at once. */
  const moveItem = (id: string, by: -1 | 1) => {
    const at = lines.findIndex((l) => l.id === id);
    let to = at + by;
    while (lines[to]?.kind === "item" && (lines[to] as Extract<Line, { kind: "item" }>).locked) to += by;
    if (at < 0 || to < 0 || to >= lines.length) return;
    const next = [...lines];
    const [line] = next.splice(at, 1);
    next.splice(to, 0, line!);
    reordered(next);
  };
  const canMove = (id: string, by: -1 | 1) => {
    const at = lines.findIndex((l) => l.id === id);
    let to = at + by;
    while (lines[to]?.kind === "item" && (lines[to] as Extract<Line, { kind: "item" }>).locked) to += by;
    return to >= 0 && to < lines.length;
  };
  /** A section and its pages, as one block. */
  const blockOf = (list: Line[], id: string) => {
    const from = list.findIndex((l) => l.id === id);
    let to = from + 1;
    while (to < list.length && list[to]!.kind === "item") to++;
    return { from, to };
  };
  const moveSection = (id: string, by: -1 | 1) => {
    const { from, to } = blockOf(lines, id);
    const block = lines.slice(from, to);
    const rest = [...lines.slice(0, from), ...lines.slice(to)];
    // Up: before the section above (or the pages at the top). Down: after the section below.
    let at = from;
    if (by < 0) {
      at = from - 1;
      while (at > 0 && rest[at]!.kind === "item") at--;
      if (at < 0) return;
    } else {
      if (from >= rest.length) return;
      at = blockOf(rest, rest[from]!.id).to;
    }
    rest.splice(at, 0, ...block);
    persist(rest);
  };
  const moveTo = (id: string, section: string | null) => {
    const line = lines.find((l) => l.id === id);
    if (!line) return;
    const rest = lines.filter((l) => l.id !== id);
    if (section === null) {
      // No heading: with the pages at the top, before the first heading.
      const first = rest.findIndex((l) => l.kind === "head");
      rest.splice(first < 0 ? rest.length : first, 0, line);
    } else {
      const head = rest.findIndex((l) => l.kind === "head" && keyOf(l.section) === keyOf(section));
      if (head < 0) rest.push({ kind: "head", id: headId(section), label: `the heading ${section}`, section, heading: section }, line);
      else rest.splice(blockOf(rest, rest[head]!.id).to, 0, line);
    }
    persist(rest, section ? `${line.label} is under ${section} now.` : `${line.label} is under no heading now.`);
  };
  const startSection = (id: string, name: string) => {
    if (headings.some((h) => keyOf(h) === keyOf(name))) return void toastError("That heading is already in the room", new Error("Move the page to it, or choose another name."));
    const at = lines.findIndex((l) => l.id === id);
    const next = [...lines];
    next.splice(at, 0, { kind: "head", id: headId(name), label: `the heading ${name}`, section: name, heading: name });
    persist(next);
  };
  const addSection = (name: string) => {
    if (headings.some((h) => keyOf(h) === keyOf(name))) return void toastError("That heading is already in the room", new Error("Choose another name."));
    setLines((was) => [...was, { kind: "head", id: headId(name), label: `the heading ${name}`, section: name, heading: name }]);
  };
  const renameSection = (id: string, name: string) => {
    if (!name) return persist(lines.filter((l) => l.id !== id), "The heading is gone. Its pages stay in the room.");
    if (lines.some((l) => l.kind === "head" && l.id !== id && keyOf(l.section) === keyOf(name))) return void toastError("That heading is already in the room", new Error("Two sections cannot share a name."));
    persist(lines.map((l) => (l.id === id && l.kind === "head" ? { ...l, id: headId(name), section: name, heading: name, label: `the heading ${name}` } : l)));
  };
  const opens = (id: string, title: string, next: string, entry = false) =>
    start(async () => {
      const done = await caught(`When ${title} opens did not change`, (entry ? setEntryOpensAction : setItemOpensAction)(roomId, id, next));
      if (!done) return;
      if (done.error) toastError(`When ${title} opens did not change`, new Error(done.error));
      else if (done.notice) toast(done.notice, { tone: "success" });
    });
  const takeOut = async (item: FrontItemData) => {
    const came = entryOf(item.id);
    const yes = await confirm({
      title: `Take ${item.title} out of the room?`,
      message: keepsUp && came ? `People stop seeing it at once. It stays out while the rest of ${came.name} keeps up.` : "People stop seeing it at once, and its link in the room stops working.",
      confirmLabel: "Take it out",
      tone: "danger",
    });
    if (!yes) return;
    start(async () => {
      if (await did("Could not take it out", removeItemAction(roomId, item.id))) toast(`${item.title} is out of the room.`, { tone: "success" });
    });
  };
  const takeOutWhole = async (id: string, name: string, n: number) => {
    if (!(await confirm({ title: `Take all of ${name} out of the room?`, message: `People stop seeing ${n ? `its ${pagesWord(n)}` : "it"} at once, and their links in the room stop working.`, confirmLabel: "Take it out", tone: "danger" }))) return;
    start(async () => {
      if (await did("Could not take it out", removeEntryAction(roomId, id))) toast(`${name} is out of the room.`, { tone: "success" });
    });
  };
  const standard = async () => {
    if (!front.home) return;
    if (!(await confirm({ title: "Go back to the standard front page?", message: `People land on the list of what is in the room. ${front.home.title} stays in the room, in the list.`, confirmLabel: "Use the standard page" }))) return;
    start(async () => void (await did("The front page did not change", setFrontPageAction(roomId, null))));
  };

  // The one step that puts a draft front page in front of people. The custom page before it was in the room only to open it, so it goes out with the change (it stays in the library), as when a page is made on a draft room.
  const useDraft = async () => {
    if (!frontDraft) return;
    const before = front.home;
    if (!(await confirm({ title: `Use ${frontDraft.title} as the front page?`, message: `Everyone who has the room lands on it from now on.${before ? ` ${before.title} leaves the room; it stays in your library.` : ""}`, confirmLabel: "Use as the front page" }))) return;
    start(async () => {
      if (!(await did("The front page did not change", useFrontDraftAction(roomId)))) return;
      if (before) await did("The page before it stayed in the room", removeItemAction(roomId, before.id));
      toast(`${frontDraft.title} opens the room now.`, { tone: "success" });
    });
  };

  /** The room already uses what a room for a few documents hides (sections, or steps people take before something opens): then each row's menu shows it all, as before. */
  const inUse = headings.length > 0 || steps.length > 0 || rows.some((r) => r.item.gated);
  const itemMenu = (item: FrontItemData, index: number) => {
    const row = rowOf.get(item.id);
    const locked = follows(item.id);
    const o = row ? opensChoices(row.item, steps) : null;
    const mine = sectionAt.get(item.id) ?? null;
    const others = headings.filter((h) => keyOf(h) !== keyOf(mine));
    // A room for a few documents: move it, open it, take it out. The rest waits behind More options, until the room uses it.
    if (!inUse)
      return (
        <Menu>
          <MenuTrigger asChild>
            <IconButton aria-label={`More for ${item.title}`} className={e.rowMore}>
              <MoreIcon />
            </IconButton>
          </MenuTrigger>
          <MenuContent align="end" aria-label={`More for ${item.title}`}>
            {!locked && (
              <>
                <MenuItem disabled={!canMove(item.id, -1)} onSelect={() => moveItem(item.id, -1)}>
                  Move up
                </MenuItem>
                <MenuItem disabled={!canMove(item.id, 1)} onSelect={() => moveItem(item.id, 1)}>
                  Move down
                </MenuItem>
              </>
            )}
            {row?.page && (
              <MenuItem asChild>
                <Link href={`/p/${row.page.id}`}>Open the document</Link>
              </MenuItem>
            )}
            <MenuItem tone="danger" onSelect={() => void takeOut(item)}>
              Take it out
            </MenuItem>
            <MenuSeparator />
            <MenuSub>
              <MenuSubTrigger>More options</MenuSubTrigger>
              <MenuSubContent>
                {o && (
                  <>
                    <MenuLabel>When it opens</MenuLabel>
                    <MenuRadioGroup aria-label="When it opens" value={o.value} onValueChange={(next) => next !== o.value && opens(item.id, item.title, next)}>
                      {o.choices.map((c) => (
                        <MenuRadioItem key={c.value} value={c.value}>
                          {opensLabel(c)}
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                    <MenuSeparator />
                  </>
                )}
                <MenuItem onSelect={() => setNaming({ title: "New section", hint: `${item.title} moves into it.`, done: (name) => moveTo(item.id, name) })}>Put it under a heading…</MenuItem>
                <MenuItem onSelect={() => setSettings(item.id)}>{itemSettingsWords(row)}</MenuItem>
              </MenuSubContent>
            </MenuSub>
          </MenuContent>
        </Menu>
      );
    return (
      <Menu>
        <MenuTrigger asChild>
          <IconButton aria-label={`More for ${item.title}`} className={e.rowMore}>
            <MoreIcon />
          </IconButton>
        </MenuTrigger>
        <MenuContent align="end" aria-label={`More for ${item.title}`}>
          {o && (
            <MenuSub>
              <MenuSubTrigger>When it opens</MenuSubTrigger>
              <MenuSubContent>
                <MenuRadioGroup aria-label="When it opens" value={o.value} onValueChange={(next) => next !== o.value && opens(item.id, item.title, next)}>
                  {o.choices.map((c) => (
                    <MenuRadioItem key={c.value} value={c.value}>
                      {opensLabel(c)}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuSubContent>
            </MenuSub>
          )}
          {others.length > 0 || mine ? (
            <MenuSub>
              <MenuSubTrigger>Move to a section</MenuSubTrigger>
              <MenuSubContent>
                {others.map((h) => (
                  <MenuItem key={h} onSelect={() => moveTo(item.id, h)}>
                    {h}
                  </MenuItem>
                ))}
                {mine && <MenuItem onSelect={() => moveTo(item.id, null)}>No section</MenuItem>}
                <MenuSeparator />
                <MenuItem onSelect={() => setNaming({ title: "New section", hint: `${item.title} moves into it.`, done: (name) => moveTo(item.id, name) })}>New section…</MenuItem>
              </MenuSubContent>
            </MenuSub>
          ) : (
            // No section to move to yet: the one choice there is, in the words the simpler menu uses (readiness L29).
            <MenuItem onSelect={() => setNaming({ title: "New section", hint: `${item.title} moves into it.`, done: (name) => moveTo(item.id, name) })}>Put it under a heading…</MenuItem>
          )}
          {index > 0 && lines[index - 1]?.kind === "item" && <MenuItem onSelect={() => setNaming({ title: "Start a section here", hint: `${item.title} and what follows it go under the new heading.`, done: (name) => startSection(item.id, name) })}>Start a section here…</MenuItem>}
          {!locked && (
            <>
              <MenuItem disabled={!canMove(item.id, -1)} onSelect={() => moveItem(item.id, -1)}>
                Move up
              </MenuItem>
              <MenuItem disabled={!canMove(item.id, 1)} onSelect={() => moveItem(item.id, 1)}>
                Move down
              </MenuItem>
            </>
          )}
          <MenuSeparator />
          {row?.page && (
            <MenuItem asChild>
              <Link href={`/p/${row.page.id}`}>Open the document</Link>
            </MenuItem>
          )}
          <MenuItem onSelect={() => setSettings(item.id)}>{itemSettingsWords(row)}</MenuItem>
          <MenuItem tone="danger" onSelect={() => void takeOut(item)}>
            Take it out
          </MenuItem>
        </MenuContent>
      </Menu>
    );
  };

  const itemRow = (item: FrontItemData, index: number) => {
    const row = rowOf.get(item.id);
    const came = entryOf(item.id);
    // A document another product keeps: where it comes from, and the last time its source refused a visitor it, are the owner's to know.
    const source = row?.reference ? `${row.reference.app === "corsac" ? "A signed document from Corsac" : "A document Fennec keeps"}, shown by reference${row.refusal ? `. Last refused${row.refusal.for ? ` to ${row.refusal.for}` : ""} ${formatRelativeTime(row.refusal.at)}: ${row.refusal.words}` : ""}` : null;
    return (
      <>
        <div className={`${visitor.item} ${e.row}`} data-room-item={item.id}>
          <FrontItem
            item={item}
            mark={
              // Why this page has no handle, said where the handle would be reached for.
              // Where every page follows its space, the line over the list has said it once.
              manage && came && follows(item.id) && mixedOrder ? (
                <span className={e.followsNote} title={`${came.name} is in this room whole and keeps up, so its pages stay in the order they have there. Move a page in ${came.name} to move it here.`}>
                  <Icon name="refresh" />
                  <span>In {possessive(came.name)} own order</span>
                </span>
              ) : undefined
            }
            trailing={
              manage ? (
                <span className={e.rowTools}>
                  {row && !keepsUp && hasNewer(row) && (
                    <button type="button" className={`fx-btn fx-btn-sm ${e.newer}`} onClick={() => setNewer(item.id)}>
                      <Icon name="refresh" />
                      <span>Newer version, publish it</span>
                    </button>
                  )}
                  {itemMenu(item, index)}
                </span>
              ) : null
            }
          />
        </div>
        {manage && source && (
          <p className={e.rowNote} data-refusal={row?.refusal?.code}>
            {source}
          </p>
        )}
      </>
    );
  };

  const headRow = (line: Extract<Line, { kind: "head" }>) => {
    const n = countUnder(line.id);
    const { from, to } = blockOf(lines, line.id);
    const first = !lines.slice(0, from).some((l) => l.kind === "head") && from === 0;
    return (
      <div className={`${visitor.sectionHead} ${e.headLine}`} role="heading" aria-level={3} data-room-section={line.heading}>
        {manage ? (
          <HeadingField heading={line.section ?? ""} placeholder={line.heading} onSave={(next) => renameSection(line.id, next)} />
        ) : (
          <span>{line.heading}</span>
        )}
        {n > 0 && <span className={visitor.sectionCount}>{n === 1 ? "1 document" : `${n} documents`}</span>}
        {manage && (
          <span className={e.headTools}>
            <Menu>
              <MenuTrigger asChild>
                <IconButton aria-label={`More for the section ${line.heading}`} className={e.rowMore}>
                  <MoreIcon />
                </IconButton>
              </MenuTrigger>
              <MenuContent align="end">
                {line.section && <MenuItem onSelect={() => setAdding({ section: line.section })}>Add pages here</MenuItem>}
                <MenuItem disabled={first} onSelect={() => moveSection(line.id, -1)}>
                  Move section up
                </MenuItem>
                <MenuItem disabled={to >= lines.length} onSelect={() => moveSection(line.id, 1)}>
                  Move section down
                </MenuItem>
                {line.section && (
                  <>
                    <MenuSeparator />
                    <MenuItem onSelect={() => renameSection(line.id, "")}>Remove the heading</MenuItem>
                  </>
                )}
              </MenuContent>
            </Menu>
          </span>
        )}
      </div>
    );
  };

  const list = manage ? (
    <SortableList
      label="What is in this room, in order"
      className={`${e.sortable} ${total >= 12 ? e.dense : ""}`}
      items={lines}
      onReorder={reordered}
      renderItem={(line, index) =>
        line.kind === "head" ? (
          <>
            {headRow(line)}
            {countUnder(line.id) === 0 && line.section && (
              <button type="button" className={e.dropHint} onClick={() => setAdding({ section: line.section })}>
                <PlusIcon />
                <span>Add pages to {line.heading}, or drag one here</span>
              </button>
            )}
          </>
        ) : (
          itemRow(line.item, index)
        )
      }
    />
  ) : (
    <ul className={`${visitor.items} ${total >= 12 ? visitor.itemsDense : ""}`}>
      {lines.map((line, index) => (
        <li key={line.id} className={line.kind === "head" ? e.plainHead : undefined}>
          {line.kind === "head" ? headRow(line) : itemRow(line.item, index)}
        </li>
      ))}
    </ul>
  );

  // What keeps up and what was added whole, said once above the list, with the way to take it out.
  const wholes = content.entries.map((w) => {
    const menu = manage && (
      <Menu>
        <MenuTrigger asChild>
          <IconButton aria-label={`More for all of ${w.name}`} className={e.rowMore}>
            <MoreIcon />
          </IconButton>
        </MenuTrigger>
        <MenuContent align="end">
          {keepsUp && (
            <>
              <MenuLabel>Its pages open</MenuLabel>
              <MenuRadioGroup aria-label="Its pages open" value={opensChoices(w, steps).value} onValueChange={(next) => opens(w.id, w.name, next, true)}>
                {opensChoices(w, steps).choices.map((c) => (
                  <MenuRadioItem key={c.value} value={c.value}>
                    {opensLabel(c)}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
              <MenuSeparator />
            </>
          )}
          <MenuItem tone="danger" onSelect={() => void takeOutWhole(w.id, w.name, w.items.length)}>
            Take all of it out
          </MenuItem>
        </MenuContent>
      </Menu>
    );
    const words = keepsUp
      ? w.off
        ? `${w.name} is not showing: ${w.off}`
        : `All of ${w.name} is in this room and keeps up: ${w.items.length ? `${pagesWord(w.items.length)} now` : "no page to show yet"}${w.cut ? ", its first 300" : ""}. A page added there appears here, in ${possessive(w.name)} own order.`
      : `${w.name} was added whole: ${pagesWord(w.items.length)}, as ${w.items.length === 1 ? "it was" : "they were"} then.`;
    return (
      <li key={w.id} className={e.wholeRow}>
        <Icon name={keepsUp ? "refresh" : "folder"} />
        <span>{words}</span>
        {menu}
      </li>
    );
  });

  // What the room withholds: while it keeps up, each page not shown or shown in an older version; pinned, each item it will not serve.
  const held = content.held;
  // Pages held back in spaces this person cannot read: counted and explained, never named.
  const unnamed = content.heldUnnamed;
  const hidden = held.length + unnamed.reduce((n, u) => n + u.count, 0) + withdrawn.length;
  const home = front.home;
  const homeRow = home ? rowOf.get(home.id) : null;
  const framed = !!home && manage && home.kind === "artifact";
  // A custom room: the page is the whole room for a visitor, so nothing of the standard page is drawn round it here either.
  const whole = !!home?.served;
  const elements = useMemo(
    () => ({ name: roomName, sender: owner ? { name: owner, organisation } : null, note: note ? fillNote(note, front.fields) : null, items: elementItems(front.sections), ask: { on: false, to: owner?.split(/\s+/)[0] ?? null, note: "People ask you here. Nothing is sent from this screen." } }),
    [roomName, front.sections, front.fields, owner, organisation, note],
  );
  const homeSection = home && (
    <section className={`${e.homeFrame} ${whole ? e.homeWhole : ""}`} aria-label={whole ? "The room, as people see it" : "The page that opens the room"} data-room-home={home.id}>
      <div className={e.homeBar}>
        <span className={e.homeText}>
          <ArtifactIcon size={16} />
          <strong>{home.title}</strong>
          <span className="fx-hint">{whole ? "This page is the whole room." : home.shut ? "Opens the room once a person has taken its steps." : "Opens the room."}</span>
        </span>
        {manage && (
          <span className={e.rowTools}>
            {homeRow && !keepsUp && hasNewer(homeRow) && (
              <button type="button" className={`fx-btn fx-btn-sm ${e.newer}`} onClick={() => setNewer(home.id)}>
                <Icon name="refresh" />
                <span>Newer version, publish it</span>
              </button>
            )}
            {homeRow?.page && (
              <Link className="fx-btn fx-btn-sm" href={`/p/${homeRow.page.id}`}>
                <Icon name="pencil" />
                <span>Edit the page</span>
              </Link>
            )}
            <button type="button" className="fx-btn fx-btn-sm" onClick={() => setCustom(true)}>
              Change
            </button>
            {whole && (
              <button type="button" className="fx-btn fx-btn-sm" onClick={() => setHelp(true)}>
                Room elements
              </button>
            )}
            <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" onClick={() => setSettings(home.id)}>
              Settings
            </button>
          </span>
        )}
      </div>
      {framed ? (
        // The page itself, as someone arriving gets it: the same sandboxed frame, with nobody's name filled in.
        <div className={e.homeStage}>
          <ArtifactFrame
            key={`${home.id}:${homeRow?.shown ?? ""}:${homeRow?.latest ?? ""}`}
            title={home.title}
            guard={frameGuard}
            mint={() => editorFrameAction(roomId, home.id)}
            report={(token) => editorReportFrameAction(roomId, token)}
            reader={Object.fromEntries(Object.entries(front.fields).filter(([, value]) => value))}
            room={whole ? elements : undefined}
            onOpen={(name) => {
              const item = resolveItem(elements.items, name);
              toast(item ? `A visitor opens ${item.title} from here.` : `This room holds nothing called ${name}. A visitor gets the room's list instead.`);
            }}
          />
        </div>
      ) : (
        <p className={e.homeNote}>
          {/* Preview is the bar's, for the people who manage the room: nobody else is pointed at it. */}
          {!manage
            ? home.kind === "doc"
              ? "A page of your library opens the room, drawn in the room's own look."
              : "An interactive page opens the room. The people who manage the room see it running here."
            : home.shut
              ? "It is shut until a person has taken the room's steps, so nothing of it shows here. Preview as a person to see it open."
              : home.kind === "doc"
                ? "A page of your library opens the room, drawn in the room's own look. Preview shows it."
                : "Preview shows it running."}
        </p>
      )}
      {whole && manage && leftOut && leftOut.missing.length > 0 && (
        <p className={e.homeNote} data-room-missing="">
          {leftOut.missing.length === 1 ? `This page links to ${leftOut.missing[0]}, which this room does not hold.` : `This page links to ${leftOut.missing.slice(0, 4).join(", ")}${leftOut.missing.length > 4 ? " and more" : ""}, which this room does not hold.`} Pressed, such a link opens the room's list instead of nothing. Give an item that name, or edit the page.
        </p>
      )}
      {whole && leftOut && (
        <p className={e.homeNote} data-room-left-out="">
          {leftOut.items && leftOut.ask
            ? "This page does not place the room's items or its question box, so people get a small In this room button of ours for both."
            : leftOut.items
              ? "This page leaves some of the room's items out of reach, so people get a small In this room button of ours that lists them all."
              : leftOut.ask
                ? "This page does not place the question box, so people get a small Ask a question button of ours."
                : "This page places the room's items and its question box itself. Nothing of ours is drawn over it but one thin credit strip."}
        </p>
      )}
    </section>
  );

  return (
    <div className={e.canvas}>
      <div className={`${visitor.page} ${e.paper}`} style={accent as CSSProperties} data-room-canvas="">
        {/* A custom room is its page: no bar, greeting or sender's card is drawn round it for a visitor, so none is here. */}
        {whole ? (
          homeSection
        ) : (
          <div className={`${visitor.bar} ${e.brandBar}`}>
            <div className={visitor.barInner}>
              <span className={visitor.brand}>
                <FrontBrand look={{ name: lookName }} organisation={organisation} roomName={null} logoSrc={logo} />
              </span>
            </div>
          </div>
        )}
        <div className={`${visitor.main} ${e.main}`}>
          {whole ? (
            <section className={e.holds} aria-labelledby="room-holds">
              <h2 id="room-holds" className={visitor.eyebrow}>
                Behind the page
              </h2>
              <p className="fx-hint">Vulpes draws none of this round your page. Each is yours to place in it, and says here whether your page does.</p>
              <div className={e.holdsField} data-room-part="name">
                <span className="fx-label">The room's name</span>
                {manage ? <TitleField roomId={roomId} name={roomName} /> : <span>{roomName}</span>}
                <span className="fx-hint">{leftOut?.name ? "Your page shows it where you placed it. It also heads the door, the invitation and each item people open." : <>Not in your page: put <code>data-room-name</code> on a heading to show it. It still heads the door, the invitation and each item people open.</>}</span>
              </div>
              {owner && manage && (
                <div className={e.holdsField} data-room-part="note">
                  <span className="fx-label">Welcome message</span>
                  <NoteField roomId={roomId} note={note} />
                  <span className="fx-hint">{leftOut?.note ? "Your page shows it where you placed it, and the invitation carries it." : <>Not in your page, so people read it in the invitation only. Put <code>data-room-note</code> on an empty box to show it.</>}</span>
                </div>
              )}
              {owner && (
                <div className={e.holdsField} data-room-part="sender">
                  <span className="fx-label">From</span>
                  <span>
                    {owner}, {organisation}
                  </span>
                  <span className="fx-hint">{leftOut?.sender ? "Your page shows who sent the room where you placed it." : <>Not in your page. Put <code>data-room-sender</code> on an empty box to show who sent the room.</>}</span>
                </div>
              )}
            </section>
          ) : (
            <>
              <FrontGreeting preparedFor={front.fields.company || null} title={manage ? <TitleField roomId={roomId} name={roomName} /> : roomName} />
              {owner && <FrontSender name={owner} organisation={organisation} plain={!note} note={manage ? <NoteField roomId={roomId} note={note} /> : note ? <FrontNote>{fillNote(note, front.fields)}</FrontNote> : null} />}
            </>
          )}
          {manage && frontDraft && (
            <section className={e.homeFrame} aria-label="A draft front page" data-room-front-draft={frontDraft.pageId}>
              <div className={e.homeBar}>
                <span className={e.homeText}>
                  <ArtifactIcon size={16} />
                  <strong>{frontDraft.title}</strong>
                  <span className="fx-hint">A draft front page. Nobody outside sees it yet.</span>
                </span>
                <span className={e.rowTools}>
                  <Link className="fx-btn fx-btn-sm" href={`/p/${frontDraft.pageId}`}>
                    <Icon name="eye" />
                    <span>Read it through</span>
                  </Link>
                  <button type="button" className="fx-btn fx-btn-sm fx-btn-primary" onClick={useDraft}>
                    Use as the front page
                  </button>
                  <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" onClick={() => start(async () => void (await did("The draft was not set aside", discardFrontDraftAction(roomId))))}>
                    Discard
                  </button>
                </span>
              </div>
              <p className={e.homeNote}>{home ? `People still land on ${home.title}. Using this one puts it in front of everyone who has the room, at once.` : "People still land on the standard front page. Using this one puts it in front of everyone who has the room, at once."}</p>
            </section>
          )}
          {!whole && homeSection}
          {total > 0 || lines.length > 0 ? (
            <section className={visitor.list} aria-labelledby="room-items">
              <FrontListHead home={!!home && !whole} total={total} />
              {wholes.length > 0 && <ul className={e.wholes}>{wholes}</ul>}
              {list}
            </section>
          ) : (
            !home && (
              <div className={e.blank}>
                <EmptyState
                  moment="empty"
                  title="Nothing in this room yet"
                  hint={manage ? "Add the documents to share. You can publish once one is in." : "Nothing has been added yet."}
                  action={
                    manage ? (
                      <button ref={addButton} type="button" className="fx-btn fx-btn-primary" onClick={() => setAdding({ section: null })}>
                        <PlusIcon />
                        <span>Add documents</span>
                      </button>
                    ) : undefined
                  }
                />
              </div>
            )
          )}
          {manage && (total > 0 || lines.length > 0 || home) && (
            <div className={e.addRow}>
              <button ref={total > 0 ? addButton : undefined} type="button" className="fx-btn" onClick={() => setAdding({ section: null })}>
                <PlusIcon />
                <span>Add documents</span>
              </button>
              {/* A room that already has sections keeps the way to another in reach; one without finds it under Settings. */}
              {headings.length > 0 && (
                <button type="button" className="fx-btn fx-btn-ghost" onClick={newSection}>
                  Add a section
                </button>
              )}
            </div>
          )}
          {hidden > 0 && (
            <div className={e.hidden}>
              <Accordion
                items={[
                  {
                    value: "hidden",
                    title: hidden === 1 ? "1 page is not showing to people" : `${hidden} pages are not showing to people`,
                    content: (
                      <ul className={e.hiddenList}>
                        {held.map((h) => (
                          <li key={`${h.pageId}-${h.itemId ?? ""}`}>
                            <Link className="fx-link" href={`/p/${h.pageId}`}>
                              {h.title}
                            </Link>
                            <span className="fx-hint">{[h.showing === null ? null : "An older version shows instead", h.why].filter(Boolean).join(". ")}</span>
                          </li>
                        ))}
                        {unnamed.map((u) => (
                          <li key={u.why}>
                            <span>{u.count === 1 ? "1 page in a space you cannot open" : `${u.count} pages in a space you cannot open`}</span>
                            <span className="fx-hint">{u.why}</span>
                          </li>
                        ))}
                        {withdrawn.map((r) => (
                          <li key={r.item.id}>
                            <span>{r.item.title}</span>
                            <span className="fx-hint">{r.item.withdrawnWhy === "moved" ? "Its page was moved, so it left the room." : "Its page was removed for good."}</span>
                            {manage && (
                              <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" onClick={() => start(async () => void (await did("Could not take it out", removeItemAction(roomId, r.item.id))))}>
                                Clear it away
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    ),
                  },
                ]}
              />
            </div>
          )}
          {/* The question box people get under the list, as it will stand: nothing is sent from here. */}
          {(total > 0 || home) && !whole && (
            <div className={e.askGhost} aria-label="What people see under the list">
              <AskForm token="" item={null} asked={null} contact={null} to={owner} home preview offNote={manage ? "People ask you here. Each question reaches you in Activity and your inbox, and your answer shows to them alone." : "People ask their questions here."} />
            </div>
          )}
        </div>
        <div className={visitor.foot}>
          <span>
            {/* A name that ends in its own full stop ("Larkmoor Supply Co.") is not given a second one. */}
            A room from {organisation}
            {organisation.endsWith(".") ? "" : "."} <FrontCredit />
          </span>
        </div>
      </div>
      {manage && (
        <>
          <AddPages roomId={roomId} roomName={roomName} spaces={spaces} keepsUp={keepsUp} open={!!adding} onOpenChange={(open) => !open && setAdding(null)} section={adding?.section ?? null} />
          <AddReference roomId={roomId} sources={sources} open={document} onOpenChange={setDocument} />
          <NameDialog ask={naming} onClose={() => setNaming(null)} />
          <Dialog open={help} onOpenChange={setHelp}>
            <DialogContent size="lg">
              <DialogTitle>Room elements</DialogTitle>
              <DialogDescription>
                Your page is the whole room, so it places the room's parts itself, with attributes. Put them on anything you have designed; unstyled, they take your page's font and colour.
              </DialogDescription>
              <div className={e.elementHelp}>
                <ul className={e.elementList}>
                  <li>
                    <code>data-room-item="The proposal"</code> on a card, a button or a link opens that item. Name it by its title.
                  </li>
                  <li>
                    <code>data-room-items</code> on an empty box is filled with the room's list. Add <code>data-room-section="A heading"</code> for one section.
                  </li>
                  <li>
                    <code>data-room-ask</code> on an empty box is the question box. Questions reach you in Activity.
                  </li>
                  <li>
                    <code>data-room-name</code> on a heading is the room's name. <code>data-room-sender</code> on an empty box is who sent it, and <code>data-room-note</code> on an empty box is your welcome message, written for each reader.
                  </li>
                  <li>
                    <code>data-reader-field="first_name"</code> is filled with each reader's name, as before.
                  </li>
                </ul>
                <p className="fx-hint">Leave one out and the room adds a small button of its own for it, so nobody is stuck. This example uses them all:</p>
                <pre className={e.elementCode}>{ROOM_ELEMENTS_EXAMPLE}</pre>
              </div>
              <DialogFooter>
                <CopyButton value={ROOM_ELEMENTS_EXAMPLE} label="Copy the example" />
                <DialogClose className="fx-btn">Close</DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <FrontPageDialog roomId={roomId} roomName={roomName} open={custom} onOpenChange={setCustom} ai={aiOff} outlook={{ items: front.sections.reduce((n, s) => n + s.items.length, 0), colour: brandColour, space: spaceName }} previous={home ? { id: home.id, title: home.title } : null} inRoom={rows.filter((r) => r.page?.kind === "artifact" && !r.item.isHome && !r.item.withdrawnAt).map((r) => ({ id: r.item.id, title: r.item.title }))} />
          {settings && rowOf.get(settings) && <ItemSettings key={settings} roomId={roomId} row={rowOf.get(settings)!} onClose={() => setSettings(null)} steps={steps} keepsUp={keepsUp} whole={entryOf(settings)} />}
          {newer && rowOf.get(newer) && <PublishNewer roomId={roomId} row={rowOf.get(newer)!} open onOpenChange={(open) => !open && setNewer(null)} />}
        </>
      )}
    </div>
  );
}

/** The heading each page stands under, read off the run: the last heading above it, or none. */
function sectionsOf(lines: readonly Line[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  let section: string | null = null;
  for (const l of lines) {
    if (l.kind === "head") section = l.section;
    else out.set(l.id, section);
  }
  return out;
}

/** The headings named on this screen that hold nothing yet (a heading lives in the room once a page is under it). */
function emptyHeads(lines: readonly Line[]): string[] {
  return lines.flatMap((l, i) => (l.kind === "head" && l.section && lines[i + 1]?.kind !== "item" ? [l.section] : []));
}

/** An "Opens" choice in the menu's own words: no talk of other screens. */
function opensLabel(c: { value: string; label: string }): ReactNode {
  if (c.value === "now") return "Straight away";
  if (c.value === "nda") return "After they accept an NDA";
  if (c.value === "approval") return "After you let them in";
  return c.label;
}
