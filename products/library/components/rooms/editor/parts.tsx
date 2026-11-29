"use client";

import { useEffect, useState, useTransition } from "react";
import { formatDate } from "@codefox/shared/format";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Checkbox, Switch } from "@/packages/brand/react/Choice";
import { Combobox } from "@/packages/brand/react/Combobox";
import { Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Segmented } from "@/packages/brand/react/Filter";
import { FilterMenu } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Input, SearchInput, Textarea } from "@/packages/brand/react/inputs";
import { Accordion } from "@/packages/brand/react/Navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { errorMessage, toast, toastError } from "@/packages/brand/react/toast-store";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import type { ReferenceSource } from "@/lib/rooms/references/add";
import type { PickerPage, PickerSpace } from "@/lib/rooms/picker";
import type { ItemRow } from "@/lib/rooms/screens";
import type { WholeAdded, WholeView } from "@/lib/rooms/whole";
import { publishAction } from "@/app/(app)/rooms/actions";
import { addReferenceAction, findDocumentsAction, type FindState } from "@/app/(app)/rooms/reference-actions";
import { removeItemAction } from "@/app/(app)/rooms/actions";
import {
  addItemsAction,
  addWholeAction,
  askRoomsMayShowAction,
  findPagesAction,
  itemVersionsAction,
  letRoomsShowAction,
  removeEntryAction,
  removeItemsAction,
  saveItemAction,
  setKeepsUpAction,
  type PickerState,
  type VersionsState,
} from "@/app/(app)/rooms/[id]/builder-actions";
import { possessive } from "@/lib/rooms/possessive";
import { setSectionsAction } from "@/app/(app)/rooms/[id]/front-actions";
import { OpensField, type OpensStepRef } from "../Opens";
import { caught, toastRefusal } from "../failed";
import styles from "../rooms.module.css";
import { useRoomSide } from "./RoomWork";

/**
 * The dialogs the room's editor opens (components/rooms/editor/RoomEditor.tsx): adding pages (several at once, a whole
 * space or a folder, from every space the owner can read), a document from Fennec or Corsac by reference,
 * one item's settings, and publishing a newer version of a page to a room that does not
 * keep up. Each is opened by the editor, which holds whether it is open.
 */

/** Names as a sentence says them, the list cut after three: "Acme, Globex, Initech and 3 more". */
const listed = (names: readonly string[]) => {
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : [...names];
  return shown.length < 2 ? (shown[0] ?? "") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
};

const kindWord = (kind: string) => (kind === "artifact" ? "Interactive page" : kind === "file" ? "File" : "page");

const pagesWord = (n: number) => (n === 1 ? "1 page" : `${n} pages`);

/** What adding a space or folder whole did, in one toast: how many went in, and what was left out and why. */
function wholeAddedWords(w: WholeAdded, roomName: string): string {
  const went = w.added.length ? `${pagesWord(w.added.length)} of ${w.name} added to ${roomName}.` : `${w.name} is in ${roomName}. None of its pages can show yet.`;
  const left = w.left.length ? ` Left out: ${listed(w.left.map((l) => l.title))}. ${w.left.length === 1 ? w.left[0]!.why : "Each is marked internal or confidential, or has no version that may leave."}` : "";
  const already = w.already ? ` ${pagesWord(w.already)} already in the room ${w.already === 1 ? "was" : "were"} not added twice.` : "";
  return `${went}${left}${already}${w.keepsUp ? " It keeps up from here." : ""}`;
}

/**
 * The picker: search every space you can read, narrow it by a space, tick several, add them at once, or add a whole
 * space or a folder. `section` is the heading the pages added go under, when it was opened from one.
 */
export function AddPages({ roomId, roomName, spaces: initialSpaces, keepsUp, open, onOpenChange: setOpen, section = null }: { roomId: string; roomName: string; spaces: PickerSpace[]; keepsUp: boolean; open: boolean; onOpenChange: (open: boolean) => void; section?: string | null }) {
  const [q, setQ] = useState("");
  const [space, setSpace] = useState("");
  const [found, setFound] = useState<PickerState | null>(null);
  const [picked, setPicked] = useState<Map<string, PickerPage>>(new Map());
  const [busy, start] = useTransition();
  const [tick, setTick] = useState(0);
  const words = useDebounced(q, 250);
  const confirm = useConfirm();
  useEffect(() => {
    if (!open) return;
    let live = true;
    void findPagesAction(roomId, words, space || null)
      .catch((error: unknown): PickerState => ({ error: errorMessage(error) }))
      .then((r) => {
        if (!live) return;
        setFound(r);
        // One toast rewritten in place, however many searches fail while typing.
        if (!r.ok) toastError("The pages could not be read", new Error(r.error), { id: `room-picker:${roomId}` });
      });
    return () => {
      live = false;
    };
  }, [open, roomId, words, space, tick]);
  const spaces = found?.ok ? found.spaces : initialSpaces;
  const spaceOf = (id: string) => spaces.find((s) => s.id === id);
  const pages = found?.ok ? found.pages : [];
  const bySpace = [...new Set(pages.map((p) => p.spaceId))];
  const own = found?.ok ? found.own : "";
  const recent = new Set(found?.ok ? found.recent : []);
  const inRoom = new Set(found?.ok ? found.inRoom : []);
  // Opened with nothing typed: this client's pages, then those opened lately; searched or narrowed: by space.
  const browsing = !!found?.ok && !words.trim() && !space;
  const shows = (id: string) => !!spaceOf(id)?.source && !spaceOf(id)?.refused;
  const groups = browsing
    ? [
        { key: "own", title: spaceOf(own)?.name ?? "This space", pages: pages.filter((p) => p.spaceId === own) },
        { key: "recent", title: "Opened lately", pages: pages.filter((p) => recent.has(p.id)) },
      ]
    : bySpace.filter(shows).map((id) => ({ key: id, title: spaceOf(id)!.name, pages: pages.filter((p) => p.spaceId === id) }));
  const near = (s: PickerSpace) => browsing || (space ? s.id === space : pages.some((p) => p.spaceId === s.id));
  const asks = spaces.filter((s) => !s.source && !s.refused && near(s));
  const refused = spaces.filter((s) => !!s.refused && near(s));
  const toggle = (p: PickerPage, on: boolean) =>
    setPicked((was) => {
      const next = new Map(was);
      if (on) next.set(p.id, p);
      else next.delete(p.id);
      return next;
    });
  const add = () =>
    start(async () => {
      const done = await caught("Nothing was added", addItemsAction(roomId, [...picked.values()].map((p) => ({ pageId: p.id, version: p.version ?? "latest" }))));
      if (!done) return;
      if (done.error) return void toastError("Nothing was added", new Error(done.error));
      const added = done.added ?? [];
      if (section && added.length) await setSectionsAction(roomId, added.map((itemId) => ({ itemId, section })));
      setPicked(new Map());
      setOpen(false);
      toast(added.length === 1 ? `Added to ${roomName}.` : `Added ${added.length} to ${roomName}.`, {
        tone: "success",
        action: { label: "Undo", onClick: () => void caught("Could not undo it", removeItemsAction(roomId, added)).then((r) => r && (r.error ? toastError("Could not undo it", new Error(r.error)) : toast("Taken out again."))) },
      });
    });
  // A whole space, or a page with the pages under it, in one action: named first, with what "whole" means for this room.
  const addWhole = async (what: { spaceId: string } | { pageId: string }, name: string, kind: "space" | "folder") => {
    const all = kind === "space" ? `every page in ${name}` : `${name} and every page under it`;
    const yes = await confirm({
      title: kind === "space" ? `Add all of ${name}?` : `Add ${name} with the pages under it?`,
      message: keepsUp
        ? `${roomName} keeps up with its pages, so it will show ${all} as it is at each visit: a page made there later appears, and one moved out or put in the trash disappears. Pages marked internal or confidential, and pages with nothing saved, are left out.`
        : `${roomName} will show ${all} as it is now, each at its latest named version. Nothing added there later appears unless you switch on "Keeps up with its pages". Pages marked internal or confidential, and pages with nothing saved, are left out.`,
      confirmLabel: kind === "space" ? "Add the whole space" : "Add them all",
      tone: "primary",
    });
    if (!yes) return;
    start(async () => {
      const done = await caught("Nothing was added", addWholeAction(roomId, what));
      if (!done) return;
      if (done.error || !done.whole) return void toastError("Nothing was added", new Error(done.error ?? "Try again."));
      if (section && done.whole.added.length) await setSectionsAction(roomId, done.whole.added.map((itemId) => ({ itemId, section })));
      setPicked(new Map());
      setOpen(false);
      const entry = done.whole.entryId;
      toast(wholeAddedWords(done.whole, roomName), {
        tone: "success",
        action: { label: "Undo", onClick: () => void caught("Could not undo it", removeEntryAction(roomId, entry)).then((r) => r && (r.error ? toastError("Could not undo it", new Error(r.error)) : toast("Taken out again."))) },
      });
    });
  };
  // Asked before the transition: a confirm opened inside one would wait for it to end.
  const letShow = async (s: PickerSpace) => {
    const yes = await confirm({
      title: `Let rooms show ${possessive(s.name)} pages?`,
      message: `Every room in the organisation may then show ${possessive(s.name)} pages, not only ${roomName}. Its managers can switch it off again in ${possessive(s.name)} settings; anything already in a room stays there until taken out.`,
      confirmLabel: "Let rooms show them",
    });
    if (!yes) return;
    start(async () => {
      const done = await caught("That did not work", letRoomsShowAction(roomId, s.id));
      if (!done) return;
      if (done.error) toastError("That did not work", new Error(done.error));
      else setTick((t) => t + 1);
    });
  };
  const ask = (s: PickerSpace) =>
    start(async () => {
      const done = await caught("Could not ask them", askRoomsMayShowAction(roomId, s.id));
      if (!done) return;
      if (done.error) toastError("Could not ask them", new Error(done.error));
      else toast(done.notice ?? "Asked.", { tone: "success" });
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setPicked(new Map());
      }}
    >
      <DialogContent size="lg" closeLabel="Close" aria-label="Add pages">
        <DialogTitle>{section ? `Add documents to ${section}` : "Add documents"}</DialogTitle>
        <DialogDescription>Tick the documents to add. A whole space, or a page with the pages under it, can go in at once.</DialogDescription>
        <div className={`${styles.stack} ${styles.dialogBody}`}>
        <div className={styles.pickerBar}>
          <SearchInput value={q} onValueChange={setQ} placeholder="Search documents by title" aria-label="Search documents by title" autoComplete="off" className="fx-toolbar-grow" data-autofocus="" />
          <FilterMenu facets={[{ name: "space", label: "Space", options: spaces.map((s) => ({ value: s.id, label: s.name })) }]} value={{ space }} onValueChange={(v) => setSpace(v.space ?? "")} />
        </div>
        <div className={styles.pickerResults} aria-busy={!found || undefined}>
          {found && !found.ok && <Alert tone="danger">{found.error}</Alert>}
          {found?.ok && !groups.some((g) => g.pages.length) && (
            <EmptyState bare moment="noMatches" filtered={!browsing} title={browsing ? "Nothing here can go in yet" : "No page that can go in matches"} hint={browsing ? "Search every space you can read, or let a space below show its pages in rooms." : "Try other words, or another space."} />
          )}
          {groups
            .filter((g) => g.pages.length)
            .map((g) => (
              <fieldset key={g.key} className={styles.pickerGroup}>
                <legend className={styles.pickerLegend}>{g.title}</legend>
                {/* The whole space in one action: where the group is one space this room may show. */}
                {g.key !== "recent" && shows(g.key === "own" ? own : g.key) && (
                  <div className={styles.pickerAsk}>
                    <span className="fx-hint">{keepsUp ? "Every page in it, and whatever is added later." : "Every page in it, as it is now."}</span>
                    <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => addWhole({ spaceId: g.key === "own" ? own : g.key }, g.title, "space")}>
                      Add the whole space
                    </button>
                  </div>
                )}
                {g.pages.map((p) => (
                  <div key={p.id} className={styles.pickerPage}>
                    <Checkbox
                      checked={picked.has(p.id)}
                      disabled={p.version === null || !!p.kept}
                      onCheckedChange={(c) => toggle(p, c)}
                      label={p.title}
                      description={[inRoom.has(p.id) ? "Already in the room" : null, p.kept, p.version === null ? "Nothing saved in it yet" : null, g.key === "recent" ? spaceOf(p.spaceId)?.name : null, p.format ?? (kindWord(p.kind) === "page" ? null : kindWord(p.kind)), p.under ? `${p.under === 1 ? "1 page" : `${p.under} pages`} under it` : null].filter(Boolean).join(" · ") || undefined}
                    />
                    {p.under > 0 && (
                      <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={busy} onClick={() => addWhole({ pageId: p.id }, p.title, "folder")}>
                        Add with the pages under it
                      </button>
                    )}
                  </div>
                ))}
              </fieldset>
            ))}
          {/* Each space whose pages rooms may not show yet: one row and its ask, never its pages greyed out. */}
          {asks.length > 0 && (
            <fieldset className={styles.pickerGroup}>
              <legend className={styles.pickerLegend}>Not open to rooms yet</legend>
              {asks.map((s) => {
                const n = pages.filter((p) => p.spaceId === s.id).length;
                return (
                  <div key={s.id} className={styles.pickerAsk}>
                    <span className="fx-hint">{browsing || space ? `${s.name} doesn't let rooms show its pages yet.` : `${n === 1 ? "1 page" : `${n} pages`} in ${s.name} ${n === 1 ? "matches" : "match"}, but it doesn't let rooms show its pages yet.`}</span>
                    {s.manage ? (
                      <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => letShow(s)}>
                        Let rooms show {possessive(s.name)} pages?
                      </button>
                    ) : (
                      <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => ask(s)}>
                        Ask {possessive(s.name)} managers
                      </button>
                    )}
                  </div>
                );
              })}
            </fieldset>
          )}
          {/* Other clients: one line. */}
          {refused.length > 0 && <p className="fx-hint">{browsing || space ? `Other clients' pages can't go in this room: ${listed(refused.map((s) => s.name))}.` : `Pages in ${listed(refused.map((s) => s.name))} match, but they are other clients', so they can't go in this room.`}</p>}
        </div>
        <div className={styles.formActions}>
          <button type="button" className="fx-btn fx-btn-primary" disabled={!picked.size || busy} onClick={add}>
            {picked.size ? `Add ${picked.size}` : "Add"}
          </button>
          <span className="fx-hint" aria-live="polite">
            {picked.size ? [...picked.values()].map((p) => p.title).join(", ") : "Tick the documents to add."}
          </span>
        </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A document from Fennec or Corsac, found with the person's own search there, pinned to the version it is now. */
export function AddReference({ roomId, sources, open, onOpenChange }: { roomId: string; sources: ReferenceSource[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const ready = sources.filter((s) => s.ready);
  const [app, setApp] = useState(ready[0]?.app ?? "corsac");
  const [q, setQ] = useState("");
  const [found, setFound] = useState<FindState | null>(null);
  const [picked, setPicked] = useState("");
  const [pending, start] = useTransition();
  const name = ready.find((s) => s.app === app)?.name ?? "";
  const search = () =>
    start(async () => {
      setPicked("");
      const got = await findDocumentsAction(roomId, app, q).catch((error: unknown): FindState => ({ error: errorMessage(error) }));
      setFound(got);
      if (got.error) toastError("The search did not run", new Error(got.error));
      else if (got.unanswered) toastError("The search did not run", new Error(`${name} did not answer just now. Try again in a minute.`));
    });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" closeLabel="Close" aria-label="Add a document">
        <DialogTitle>Add a document</DialogTitle>
        <DialogDescription>
A signed document from Corsac, or a document Fennec keeps. It is shown from where it lives, never copied.
        </DialogDescription>
        <div className={styles.form}>
          {ready.length > 1 && (
            <Segmented
              label="From"
              options={ready.map((s) => ({ value: s.app, label: s.name }))}
              value={app}
              onValueChange={(v) => {
                setApp(v as typeof app);
                setFound(null);
                setPicked("");
              }}
            />
          )}
          <Field label={`Search ${name}`} hint="Only documents you can see there.">
            <Input
              value={q}
              maxLength={200}
              autoComplete="off"
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  search();
                }
              }}
            />
          </Field>
          <div>
            <button type="button" className="fx-btn" disabled={pending || !q.trim()} onClick={search}>
              Search
            </button>
          </div>
          {found?.error && <p role="alert">{found.error}</p>}
          {found?.ok && found.unanswered && <p className={styles.notice}>{name} did not answer just now. Try again in a minute.</p>}
          {found?.ok && !found.unanswered && !found.offers?.length && <p className={styles.meta}>Nothing there by that name that you can see{app === "corsac" ? " and that is signed" : ""}.</p>}
          {!!found?.offers?.length && (
            <fieldset className={styles.section}>
              <legend className={styles.sectionTitle}>Documents</legend>
              {found.offers.map((o) => (
                <label key={o.id} className={styles.choice}>
                  <input type="radio" name="reference-pick" value={o.id} checked={picked === o.id} onChange={() => setPicked(o.id)} />
                  <span className={styles.choiceText}>
                    <span className={styles.choiceLabel}>{o.title}</span>
                    {o.detail && <span className="fx-hint">{o.detail}</span>}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
        </div>
        <ActionForm<ActionState> action={addReferenceAction.bind(null, roomId)} className={styles.form} closeDialogOnSuccess onSuccess={() => onOpenChange(false)} onError={toastRefusal("The document was not added")}>
          <input type="hidden" name="app" value={app} />
          <input type="hidden" name="documentId" value={picked} />
          <Field label="Title" hint="What visitors see. The document's own title when blank.">
            <Input name="title" maxLength={200} autoComplete="off" />
          </Field>
          <Field label="Summary" hint="A line under its title.">
            <Textarea name="summary" maxLength={600} rows={2} />
          </Field>
          <Checkbox name="gated" label="Locked at first" description="Opens once the visitor has taken the room's steps, such as an NDA." />
          <div>
            <button type="submit" className="fx-btn fx-btn-primary" disabled={!picked}>Add it</button>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** An extension a file name ends in, such as ".pdf". */
const extensionOf = (name: string | null | undefined) => /\.[A-Za-z0-9]{1,8}$/.exec(name ?? "")?.[0] ?? "";

/** Whether stamping can apply: a document another product keeps, or a file not known to be anything but a PDF (a doc keeps what it had, unseen). */
export function canStamp(row: Pick<ItemRow, "page" | "reference" | "item">): boolean {
  if (row.reference) return true;
  if (row.page?.kind !== "file") return false;
  const ext = (extensionOf(row.item.downloadName) || extensionOf(row.page.title)).toLowerCase();
  return !ext || ext === ".pdf";
}

/** What the item menu calls its settings: stamping is named only where it can apply. */
export const itemSettingsWords = (row: Pick<ItemRow, "page" | "reference" | "item"> | undefined): string => (row && !canStamp(row) ? "Downloads and more…" : "Downloads, stamp and more…");

/**
 * An item's dialog, opened from its row's gear and rendered once for the whole list (never inside a table cell,
 * where it took the cell's alignment). The controls a visitor meets first, then its version and names; the
 * addresses and what it shows while locked under Advanced.
 */
export function ItemSettings({ roomId, row, onClose, steps, keepsUp, whole }: { roomId: string; row: ItemRow; onClose: () => void; steps: OpensStepRef[]; keepsUp: boolean; whole: WholeView | null }) {
  const i = row.item;
  const confirm = useConfirm();
  const [versions, setVersions] = useState<VersionsState | null>(null);
  const [downloads, setDownloads] = useState(i.downloads);
  const [stamp, setStamp] = useState(i.watermark);
  const [print, setPrint] = useState(i.print);
  const [, start] = useTransition();
  useEffect(() => {
    if (!row.page) return;
    let live = true;
    void itemVersionsAction(roomId, row.page.id)
      .catch((error: unknown): VersionsState => ({ error: errorMessage(error) }))
      .then((v) => {
        if (!live) return;
        setVersions(v);
        if (!v.ok) toastError("Its versions could not be read", new Error(v.error));
      });
    return () => {
      live = false;
    };
  }, [roomId, row.page]);
  const ext = row.page?.kind === "file" ? extensionOf(i.downloadName) || extensionOf(row.page.title) : "";
  // What a blank "Saved as" serves (lib/rooms/http.ts, savedAs): the title, with the file's extension unless it ends in it.
  const blankName = ext && !i.title.toLowerCase().endsWith(ext.toLowerCase()) ? `${i.title}${ext}` : i.title;
  // Asked before the transition: a confirm opened inside one would wait for it to end.
  const remove = async () => {
    const yes = await confirm({
      title: `Take ${i.title} out of the room?`,
      message: "Visitors stop seeing it at once, and its link in the room stops working. What they read of it stays on record.",
      confirmLabel: "Take it out",
      tone: "danger",
    });
    if (!yes) return;
    start(async () => {
      const done = await caught("Could not take it out", removeItemAction(roomId, i.id));
      if (!done) return;
      if (done.error) toastError("Could not take it out", new Error(done.error));
      else {
        toast(`${i.title} is out of the room.`, { tone: "success" });
        onClose();
      }
    });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md" closeLabel="Close" aria-label={`Edit ${i.title}`}>
        <DialogTitle>{i.title}</DialogTitle>
        <ActionForm<ActionState> action={saveItemAction.bind(null, roomId, i.id, { version: row.shown, lockedPageId: row.locked?.id ?? null })} className={`${styles.form} ${styles.dialogBody}`} closeDialogOnSuccess onSuccess={onClose} onError={toastRefusal("The item was not saved")}>
          <OpensField item={i} steps={steps} />
          <input type="hidden" name="gatedWas" value={i.gated ? "on" : ""} />
          {/* Each caption says what its box does as it stands now, ticked or not. */}
          <Checkbox name="downloads" label="Downloads" description={downloads ? "Visitors can download it." : "No download button, and no download address."} checked={downloads} onCheckedChange={setDownloads} />
          {/* Only a file (or a document another product keeps) can be a PDF to stamp; a doc keeps what it had, unseen (readiness L29). */}
          {canStamp(row) ? (
            <Checkbox name="watermark" label="Stamp PDFs with the visitor's address" description={stamp ? "On every page of the PDF they view or download." : "Not stamped."} checked={stamp} onCheckedChange={setStamp} />
          ) : (
            stamp && <input type="hidden" name="watermark" value="on" />
          )}
          <Checkbox name="print" label="Printing" description={print ? "Visitors can print it." : "The print view shows only a line saying printing is off."} checked={print} onCheckedChange={setPrint} />
          {row.page && !row.reference && keepsUp && (
            <Field label="Version" hint="This room keeps up with its pages, so people see the latest saved version.">
              <Input value={row.latest === null ? "Nothing saved yet" : `The latest saved version, now ${row.latest}`} readOnly />
            </Field>
          )}
          {row.page && !row.reference && !keepsUp && (
            <Field label="Version" hint="The one people see. They see a newer one marked as updated.">
              {versions?.ok ? (
                <Select name="version" defaultValue={String(row.shown ?? "")} search={versions.versions.length > 8}>
                  {versions.versions.map((v) => (
                    <option key={v.number} value={v.number}>{`Version ${v.number}${v.name ? `, ${v.name}` : ""}, ${formatDate(v.createdAt)}`}</option>
                  ))}
                </Select>
              ) : (
                <Input value={versions && !versions.ok ? versions.error : "Reading its versions…"} readOnly aria-busy={!versions || undefined} />
              )}
            </Field>
          )}
          {keepsUp && whole ? (
            <>
              {/* A page that came in with a whole space or folder carries its page's own title while the room keeps up. */}
              <input type="hidden" name="title" value={i.title} />
              <Field label="Title" hint={`It came in with ${whole.name}, so it carries its page's own title. Rename the page to rename it here.`}>
                <Input value={i.title} readOnly />
              </Field>
            </>
          ) : (
            <Field label="Title" hint="What visitors see.">
              <Input name="title" required maxLength={200} defaultValue={i.title} />
            </Field>
          )}
          <Field label="Summary" hint="A line under its title. Blank shows the page's own opening words.">
            <Textarea name="summary" maxLength={600} rows={2} defaultValue={i.summary ?? ""} />
          </Field>
          {(row.page?.kind === "file" || row.reference) && (
            <Field label="Saved as" hint={`The file name a download is saved under. Blank: ${blankName}.`}>
              <Input name="downloadName" maxLength={120} defaultValue={i.downloadName ?? ""} placeholder={blankName} />
            </Field>
          )}
          {/* Which page is the room's front page is chosen on the page itself (Standard or Custom): kept as it is here. */}
          {i.isHome && <input type="hidden" name="isHome" value="on" />}
          <Accordion
            items={[
              {
                value: "advanced",
                title: "Advanced",
                content: (
                  <div className={styles.form}>
                    <Field label="Address" hint="Visitors open it at …/doc/ and this: lowercase words and hyphens.">
                      <Input name="slug" required pattern="[a-z0-9][a-z0-9\-]*" maxLength={80} defaultValue={i.slug} />
                    </Field>
                    <Field label="Old addresses" hint="Addresses it answered at before, one per line: they lead here, so links already sent keep working.">
                      <Textarea name="aliases" rows={2} defaultValue={i.aliases.join("\n")} />
                    </Field>
                    <Field label="Download address" hint="Such as deck.pdf: the room's own link to this file.">
                      <Input name="downloadAlias" maxLength={80} defaultValue={i.downloadAlias ?? ""} />
                    </Field>
                    {!row.reference && (
                      <Field label="Shown while locked" hint={row.locked ? `A shorter page visitors see until it opens for them: now ${row.locked.title}, version ${row.locked.shown ?? "none"}. Changing it publishes its latest version.` : "A shorter page visitors see until it opens for them, such as a deck before the NDA. Blank: its title and summary alone."}>
                        <Combobox
                          name="lockedPageId"
                          defaultValue={row.locked?.id ?? ""}
                          options={row.locked ? [{ value: row.locked.id, label: row.locked.title }] : []}
                          loadOptions={async (q) => {
                            // A refusal or a throw: the list says it could not search, and the shared toast says why.
                            const found = await findPagesAction(roomId, q, null).catch((error: unknown): PickerState => ({ error: errorMessage(error) }));
                            if (!found.ok) {
                              toastError("The pages could not be read", new Error(found.error), { id: `room-locked-pick:${roomId}` });
                              throw new Error(found.error);
                            }
                            return found.ok ? found.pages.filter((p) => p.id !== row.page?.id && p.version !== null && found.spaces.find((x) => x.id === p.spaceId && x.source && !x.refused)).map((p) => ({ value: p.id, label: p.title })) : [];
                          }}
                          emptyText="No page by that name in a space this room may show."
                          placeholder="Search pages"
                        />
                      </Field>
                    )}
                    {row.page?.kind !== "file" && !row.reference && <input type="hidden" name="downloadName" value={i.downloadName ?? ""} />}
                  </div>
                ),
              },
            ]}
          />
          <div className={styles.dialogFoot}>
            <button type="submit" className="fx-btn fx-btn-primary">Save</button>
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-danger" onClick={remove}>
              Take it out of the room
            </button>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** A newer version of a page than the room shows, in a room that does not keep up: publishing it is a deliberate step, asked first. */
export function PublishNewer({ roomId, row, open, onOpenChange }: { roomId: string; row: ItemRow; open: boolean; onOpenChange: (open: boolean) => void }) {
  const openNewer = row.latest !== null && row.shown !== row.latest;
  const title = row.item.title;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" closeLabel="Close" aria-label={`Publish the newer version of ${title}`}>
        <DialogTitle>Publish the newer version of {title}?</DialogTitle>
        <DialogDescription>People in the room see {openNewer ? "the page as it was last saved" : "the newer short version it shows while locked"} from now on, marked as updated.</DialogDescription>
        <ActionForm<ActionState> action={publishAction.bind(null, roomId, row.item.id)} className={styles.form} closeDialogOnSuccess onSuccess={() => onOpenChange(false)} onError={toastRefusal("It was not published")}>
          <input type="hidden" name="version" value="latest" />
          {row.locked && (
            <>
              <input type="hidden" name="lockedPageId" value={row.locked.id} />
              <input type="hidden" name="lockedVersion" value="latest" />
            </>
          )}
          <div>
            <button type="submit" className="fx-btn fx-btn-primary">Publish it</button>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** Whether a page has a newer version than the room shows (of itself, or of what it shows while locked). */
export const hasNewer = (row: ItemRow) => (row.latest !== null && row.shown !== null && row.shown !== row.latest) || (!!row.locked && row.locked.latest !== null && row.locked.shown !== row.locked.latest);

/**
 * The room's one choice about following its pages, with what it means said where it is switched. Turning it either
 * way asks first, naming the consequence (G6); people who only see the room read which it is.
 */
export function KeepsUp({ roomId, roomName, manage, keepsUp, behind = 0 }: { roomId: string; roomName: string; manage: boolean; keepsUp: boolean; /** Items showing an older version than their page's newest (one chosen in its dialog, or not yet published). */ behind?: number }) {
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const change = async (next: boolean) => {
    const yes = await confirm(
      next
        ? {
            title: `Let ${roomName} keep up with its pages?`,
            message: `${
              // A version chosen per item gives way to the newest: said before it happens (readiness L22).
              behind ? `${behind === 1 ? "1 item shows an older version than its page's newest, and will show the newest" : `${behind} items show an older version than their page's newest, and will show the newest`}. ` : ""
            }From now on, an edit saved to a page in this room reaches the people in it straight away, with no publish step. A space or folder added whole shows the pages in it at each visit: a new page appears, and one moved out or put in the trash disappears. Pages marked internal or confidential, versions holding a password or key, and locked items stay as protected as they are now.`,
            confirmLabel: "Keep up",
          }
        : {
            title: `Stop ${roomName} keeping up?`,
            message:
              "Each page goes back to the version last published to this room, which may be older than what people have read while it kept up. New pages stop appearing. From then on you publish a newer version page by page, as before.",
            confirmLabel: "Stop keeping up",
          },
    );
    if (!yes) return;
    start(async () => {
      const done = await caught("That did not change", setKeepsUpAction(roomId, next));
      if (!done) return;
      if (done.error) toastError("That did not change", new Error(done.error));
      else if (done.notice) toast(done.notice, { tone: "success" });
    });
  };
  const words = keepsUp ? "An edit saved to a page reaches the people in this room straight away." : "Each page stays as it was when you added it, until you publish a newer version.";
  return manage ? <Switch checked={keepsUp} disabled={pending} onCheckedChange={(next) => void change(next)} label="Keeps up with its pages" description={words} /> : <p className="fx-hint">{keepsUp ? "This room keeps up with its pages." : "Each page shows the version its owner published."}</p>;
}


/**
 * The rare things, in Settings (owner: a room is a few documents unless its owner asks for more), under
 * the heading each belongs to. `add`: a section heading and a signed document. `kind`: a room is its documents in a
 * list or a page of your own design, and the other is one press away. Each opens on the room's page
 * (`useRoomSide().askOption`).
 */
export function RoomMore({ part, custom = false, signed = false }: { part: "add" | "kind"; /** The room is a page of its own design. */ custom?: boolean; /** A product that keeps signed documents is connected. */ signed?: boolean }) {
  const side = useRoomSide();
  if (!side) return null;
  if (part === "add")
    return (
      <div className={styles.formActions} data-room-more="add">
        <button type="button" className="fx-btn fx-btn-sm" onClick={() => side.askOption("section")}>
          Add a section
        </button>
        {signed && (
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => side.askOption("document")}>
            Add a signed document
          </button>
        )}
      </div>
    );
  return (
    <div className={styles.stack} data-room-more="kind">
      <span className="fx-hint">{custom ? "This room is a page of your own design." : "This room is its documents in a list. A page you design can be the whole room instead."}</span>
      <div>
        <button type="button" className="fx-btn fx-btn-sm" onClick={() => side.askOption(custom ? "standard" : "design")}>
          {custom ? "Go back to a list of documents" : "Design your own page"}
        </button>
      </div>
    </div>
  );
}
