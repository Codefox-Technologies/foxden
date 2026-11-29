"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { buttonClass, Button, Field, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Menu, MenuContent, MenuItem, MenuTrigger, Tooltip } from "@/packages/brand/react/Popover";
import { copyText } from "@/packages/brand/react/copy";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { duplicatePageAction, moveUnderAction, renamePageAction, restorePageAction, setFavouriteAction, trashPageAction } from "@/app/(app)/actions";
import { BriefcaseIcon, DownloadIcon, HistoryIcon, LinkIcon, MoreIcon, MoveIcon, PencilIcon, PlusIcon, StarIcon, TrashIcon } from "@/components/icons";
import { focusWhenDrawn } from "@/components/focus-when-drawn";
import { NewPageForm } from "@/components/pages/NewPageForm";
import { saveTyped } from "@/components/live/typed";
import { orToast, toastRefusal } from "@/components/settings/saved";
import { PAGE_ACTION_EVENT, pressPageAction } from "@/components/pages/page-commands";

/** The page view's own controls. Each server action re-checks the person's right; these only draw. */

/** The suite's phone width (den.css), where the header's actions fold into its menu. */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 639px)");
    const read = () => setNarrow(query.matches);
    read();
    query.addEventListener("change", read);
    return () => query.removeEventListener("change", read);
  }, []);
  return narrow;
}

export interface PageHeadProps {
  pageId: string;
  title: string;
  /** Rename, move and trash: the edit right, on a page that is not in the trash. */
  canEdit: boolean;
  /** Favourite and history: anyone who reads a page that is not in the trash. */
  actions: boolean;
  favourite: boolean;
  spaceHref: string;
  /** Where Move puts it in its own space, and where it is now ("" for the top level). */
  moveOptions: Array<{ id: string; label: string }>;
  parentId: string;
  trashDays: number;
  /** Watch (components/watches/WatchButton.tsx), drawn before the star as it is given, with no wrapper. */
  watch?: ReactNode;
  /** More items for "More actions" (components/templates/TemplateMenuItem.tsx), drawn before Rename. */
  menuItems?: ReactNode;
  /** What the head folds into "More actions" on a phone besides its own (Watch's choices). */
  narrowItems?: ReactNode;
  /** The line under the title (its subtitle), as den canon v9's record head draws it. */
  subtitle?: ReactNode;
  /** The page's own actions (Export to PDF, Share, Add to a room), drawn after the star and before the menu. */
  extra?: ReactNode;
  /** The head's own way to the history; off where the screen already has one in view (the head's provenance line). */
  history?: boolean;
  /** How many pages it holds at any depth, which its trash confirm names. */
  inside?: number;
  /** Just made in one step (`?new=1`): it opens with its title selected, ready to type over. */
  fresh?: boolean;
  /** The record's state chip, beside its title (den canon v9, 4.1). */
  state?: ReactNode;
  /** Just made from New page with its title typed (`?made=1`): the focus goes to its text, or its title where it has none to type into. */
  made?: "text" | "title";
  /** A doc's version on screen, which "Download as Markdown" downloads; none for a page that is not a doc. */
  markdownVersion?: number;
  /** Whether the person may add pages to its space, so Duplicate is offered: the edit right, on a page not in the trash. */
  canDuplicate?: boolean;
}

/** Answers a key or palette row's request (`requestPageAction`) for an action kept behind the menu. */
function usePageAction(name: string, run: () => void, enabled = true) {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (!enabled) return;
    const on = (e: Event) => (e as CustomEvent<string>).detail === name && latest.current();
    window.addEventListener(PAGE_ACTION_EVENT, on);
    return () => window.removeEventListener(PAGE_ACTION_EVENT, on);
  }, [name, enabled]);
}

/**
 * A page just made from New page (`?made=1`) opens with the focus where its work continues: the caret in its text once
 * the editor is ready, or its title where there is no text to type into (a folder, an artifact, a page you only read).
 * The address drops `made` at once, so a reload or Back does not move the focus again.
 */
function useArrival(made: PageHeadProps["made"]) {
  const router = useRouter();
  useEffect(() => {
    if (!made) return;
    router.replace(window.location.pathname, { scroll: false });
    const title = () => document.querySelector<HTMLElement>(".lib-page-view .lib-title[tabindex]");
    const editor = () => document.querySelector<HTMLElement>('.lib-page-view [contenteditable="true"]');
    const arrived = { yieldToPerson: false };
    void (made === "text" ? focusWhenDrawn(editor, arrived) : Promise.resolve(false)).then((done) => done || void focusWhenDrawn(title, arrived));
  }, [made]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * A page's head: its title, which is where it is renamed (click it, or Rename in the menu; Enter
 * saves, Escape cancels), the star and history, and the rest behind one "More actions" menu. On a
 * phone the star and history fold into that menu too. Phase 3's slots (`watch`, `menuItems`) are drawn
 * as they are given, so a slot that draws nothing leaves the head as it was.
 */
export function PageHead(props: PageHeadProps) {
  const { pageId, title, canEdit, actions, favourite } = props;
  const [editing, setEditing] = useState(canEdit && !!props.fresh);
  const [moving, setMoving] = useState(false);
  usePageAction("rename", () => setEditing(true), canEdit);
  usePageAction("move", () => setMoving(true), canEdit);
  useArrival(props.made);
  return (
    <>
      <PageHeader
        title={<PageTitle pageId={pageId} title={title} canEdit={canEdit} editing={editing} setEditing={setEditing} fresh={props.fresh} />}
        description={props.subtitle}
        state={props.state}
        actions={
          actions && (
            <div className="lib-head-actions">
              {props.watch && <span className="lib-wide-only">{props.watch}</span>}
              <span className="lib-wide-only">
                <FavouriteButton pageId={pageId} on={favourite} />
              </span>
              {props.history !== false && (
                <span className="lib-wide-only">
                  <Tooltip content="History">
                    <Link className={buttonClass({ variant: "ghost", className: "fx-btn-icon" })} href={`/p/${pageId}/history`} aria-label="History">
                      <HistoryIcon />
                    </Link>
                  </Tooltip>
                </span>
              )}
              {/* The quiet icons first, the menu among them, then the labelled actions, a primary last (den canon v9, 4.4). */}
              <PageMenu {...props} onRename={() => setEditing(true)} onMove={() => setMoving(true)} />
              {props.extra}
            </div>
          )
        }
      />
      {canEdit && <MoveDialog open={moving} setOpen={setMoving} pageId={pageId} current={props.parentId} options={props.moveOptions} />}
    </>
  );
}

/** The title as a heading, and while it is being renamed, a field in its place that looks the same. */
function PageTitle({ pageId, title, canEdit, editing, setEditing, fresh = false }: { pageId: string; title: string; canEdit: boolean; editing: boolean; setEditing: (on: boolean) => void; fresh?: boolean }) {
  const [value, setValue] = useState(title);
  const [pending, start] = useTransition();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  // Set once a key has decided the edit, so the blur that follows does not decide it again.
  const settled = useRef(false);
  // Where a click on the title put the caret: the field opens with it there, never with the whole title selected, so
  // the next key types into the title rather than replacing it. Rename (from the menu) still selects it all.
  const caret = useRef<number | null>(null);
  // Set when a key ends the rename and there is no text to go on to (Escape, or Enter on a page with no editor): the
  // focus goes back to the title it renamed, never to the page's body element. A rename ended by clicking elsewhere
  // leaves the focus where the click put it.
  const back = useRef(false);
  const heading = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!editing) {
      if (back.current) heading.current?.focus();
      back.current = false;
      return;
    }
    settled.current = false;
    setValue(title);
    const field = input.current;
    field?.focus();
    if (caret.current === null) field?.select();
    else field?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!editing || !canEdit) {
    return canEdit ? (
      <span
        ref={heading}
        className="lib-title"
        data-editable=""
        // Focusable from script only: where a rename, an Undo or a new page hands the focus back.
        tabIndex={-1}
        onClick={(e) => {
          caret.current = caretAt(e.clientX, e.clientY, e.currentTarget) ?? title.length;
          setEditing(true);
        }}
      >
        {title}
      </span>
    ) : (
      <span className="lib-title">{title}</span>
    );
  }

  // A page made in one step drops its `?new=1` once its title is decided, so a reload does not reopen the field.
  const settle = () => {
    if (new URLSearchParams(window.location.search).has("new")) router.replace(window.location.pathname, { scroll: false });
  };
  const cancel = () => {
    settled.current = true;
    back.current = true;
    settle();
    setEditing(false);
  };
  const save = (byKey = false) => {
    if (settled.current) return;
    settled.current = true;
    const next = value.trim();
    settle();
    // A page just made, or a rename ended by Enter, goes on to its text: the caret lands in the editor, so writing
    // needs no click and the next keys are words, never the page's one-letter shortcuts. Where there is no text to
    // type into (a file, a folder), Enter hands the focus back to the title (`back`).
    const onward = () => {
      const editor = fresh || byKey ? document.querySelector<HTMLElement>('.lib-page-view [contenteditable="true"]') : null;
      if (editor) editor.focus();
      else back.current = byKey;
    };
    if (!next || next === title) {
      onward();
      setEditing(false);
      return;
    }
    start(async () => {
      const form = new FormData();
      form.set("pageId", pageId);
      form.set("title", next);
      let result: Awaited<ReturnType<typeof renamePageAction>>;
      try {
        result = await renamePageAction({}, form);
      } catch (err) {
        // Offline or a 500: the field stays open on what was typed, to try again.
        settled.current = false;
        toastError("Could not rename it.", err);
        input.current?.focus();
        return;
      }
      if (result.error) {
        settled.current = false;
        toast(result.error, { tone: "danger" });
        input.current?.focus();
        return;
      }
      toast(result.notice ?? `Renamed to “${next}”.`, { tone: "success" });
      onward();
      setEditing(false);
    });
  };

  return (
    <input
      ref={input}
      className="lib-title-input"
      aria-label="Page title"
      value={value}
      required
      maxLength={200}
      autoComplete="off"
      readOnly={pending}
      aria-busy={pending || undefined}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => save()}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          save(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
      }}
    />
  );
}

/** The offset in the title's text under a point, where the browser can say (Firefox and Chromium both can). */
function caretAt(x: number, y: number, title: HTMLElement): number | null {
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  const at = doc.caretPositionFromPoint?.(x, y) ?? (() => {
    const range = document.caretRangeFromPoint?.(x, y);
    return range ? { offsetNode: range.startContainer, offset: range.startOffset } : null;
  })();
  return at && title.contains(at.offsetNode) ? at.offset : null;
}

function FavouriteButton({ pageId, on }: { pageId: string; on: boolean }) {
  const [pending, start] = useTransition();
  const label = on ? "Favourite" : "Add to favourites";
  return (
    <Tooltip content={on ? "Remove from favourites" : "Add to favourites"}>
      <button
        type="button"
        className={buttonClass({ variant: "ghost", className: "fx-btn-icon lib-star" })}
        data-page-action="favourite"
        aria-label={label}
        aria-pressed={on}
        disabled={pending}
        onClick={() =>
          start(() =>
            orToast(on ? "Could not take it out of your favourites." : "Could not add it to your favourites.", async () => {
              const result = await setFavouriteAction(pageId, !on);
              if (result.error) throw new Error(result.error);
            }),
          )
        }
      >
        <StarIcon filled={on} />
      </button>
    </Tooltip>
  );
}

const icon = (node: ReactNode) => <span className="fx-menu-icon">{node}</span>;

/** Presses a page action's own button, folded out of a phone's head (PageActions.tsx), so its dialog opens as ever. */
const pressAction = (name: string) => void pressPageAction(name);
const hasAction = (name: string) => typeof document !== "undefined" && document.querySelector(`[data-page-action="${name}"]`) !== null;

/** "More actions": the page's rarer actions, and on a phone everything in its head but Share. */
function PageMenu({ pageId, title, canEdit, favourite, spaceHref, trashDays, menuItems, narrowItems, inside = 0, markdownVersion, canDuplicate = canEdit, onRename, onMove }: PageHeadProps & { onRename: () => void; onMove: () => void }) {
  const narrow = useNarrow();
  const folded = narrow ? [hasAction("export") && "export", hasAction("room") && "room"].filter(Boolean) : [];
  const router = useRouter();
  const [, start] = useTransition();

  // Nothing to confirm (undo in place of confirm): the trash keeps it for `trashDays`, and the toast's Undo brings it
  // back. The toast names what went and how many went with it (den canon v9, 10).
  const trash = () =>
    start(() => orToast("Could not move it to the trash.", async () => {
      const result = await trashPageAction(pageId);
      if (result.error) throw new Error(result.error);
      router.push(spaceHref);
      toast(`${title} is in the trash.`, {
        description: inside
          ? `The ${inside === 1 ? "page" : `${inside} pages`} inside it went with it. The space's trash keeps them for ${trashDays} days.`
          : `The space's trash keeps it for ${trashDays} days.`,
        duration: 8000,
        action: {
          label: "Undo",
          onClick: () =>
            void orToast("Could not undo it.", async () => {
              const back = await restorePageAction(pageId);
              if (back.error) throw new Error(back.error);
              router.push(`/p/${pageId}`);
              // Undo says what it did, and the focus waits for the page to arrive, on its title.
              toast(back.notice ?? `${title} is back where it was.`, { tone: back.notice ? "info" : "success" });
              void focusWhenDrawn(() => document.querySelector<HTMLElement>(".lib-page-view .lib-title[tabindex]"));
            }),
        },
      });
    }));
  usePageAction("trash", trash, canEdit);
  // The page's own address, which is the same for everyone who may open it and follows it through a rename or a move.
  const copyLink = () =>
    void copyText(`${window.location.origin}/p/${pageId}`).then((ok) =>
      ok ? toast("Link copied.", { description: "It opens this page for anyone who can already read it.", tone: "success" }) : toast("The link could not be copied.", { description: `${window.location.origin}/p/${pageId}`, tone: "danger" }),
    );
  usePageAction("copy-link", copyLink);
  // A copy beside it, with the pages inside it; the action lands on the copy, its title ready to type over.
  const duplicate = () =>
    start(() => orToast("Could not duplicate it.", async () => {
      // What was typed since the last version goes into the copy too.
      await saveTyped();
      const result = await duplicatePageAction(pageId);
      if (result?.error) throw new Error(result.error);
    }));
  usePageAction("duplicate", duplicate, canDuplicate);
  // The page as it reads now: what was typed since the last version is made one first, and that is the one downloaded.
  const downloadMarkdown = () =>
    void saveTyped().then((cut) => {
      if (cut) router.refresh();
      window.location.assign(`/p/${pageId}/history/download?v=${cut ?? markdownVersion}`);
    });
  const toggleFavourite = () =>
    start(() =>
      orToast(favourite ? "Could not take it out of your favourites." : "Could not add it to your favourites.", async () => {
        const result = await setFavouriteAction(pageId, !favourite);
        if (result.error) throw new Error(result.error);
      }),
    );

  return (
    <Menu>
      <Tooltip content="More actions">
        <MenuTrigger className={buttonClass({ variant: "ghost", className: "fx-btn-icon" })} aria-label="More actions">
          <MoreIcon />
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="end">
        {narrow && (
          <>
            <MenuItem onSelect={toggleFavourite}>
              {icon(<StarIcon filled={favourite} />)}
              {favourite ? "Remove from favourites" : "Add to favourites"}
            </MenuItem>
            <MenuItem asChild>
              <Link href={`/p/${pageId}/history`}>
                {icon(<HistoryIcon />)}
                History
              </Link>
            </MenuItem>
            {narrowItems && (
              <>
                <div role="separator" className="fx-menu-sep" />
                {narrowItems}
              </>
            )}
            {folded.length > 0 && <div role="separator" className="fx-menu-sep" />}
            {folded.includes("export") && (
              <MenuItem onSelect={() => pressAction("export")}>
                {icon(<DownloadIcon />)}
                Export to PDF
              </MenuItem>
            )}
            {folded.includes("room") && (
              <MenuItem onSelect={() => pressAction("room")}>
                {icon(<BriefcaseIcon />)}
                Add to a room
              </MenuItem>
            )}
            <div role="separator" className="fx-menu-sep" />
          </>
        )}
        <MenuItem onSelect={copyLink}>
          {icon(<LinkIcon />)}
          Copy link
        </MenuItem>
        {markdownVersion !== undefined && (
          <MenuItem onSelect={downloadMarkdown}>
            {icon(<DownloadIcon />)}
            Download as Markdown
          </MenuItem>
        )}
        {canEdit && (
          <>
            <div role="separator" className="fx-menu-sep" />
            <MenuItem onSelect={onRename}>
              {icon(<PencilIcon />)}
              Rename
            </MenuItem>
            {canDuplicate && (
              <MenuItem onSelect={duplicate}>
                {icon(<Icon name="copy" />)}
                Duplicate
              </MenuItem>
            )}
            {/* One Move: inside this space in a dialog, which also leads to the move to another space (its own screen). */}
            <MenuItem onSelect={onMove}>
              {icon(<MoveIcon />)}
              Move
            </MenuItem>
          </>
        )}
        {/* The rarer ones (a template, a key, how it is marked), which each bring their own divider. */}
        {menuItems}
        {/* The library draws a danger item's own line over it. */}
        {canEdit && (
          <>
            <MenuItem tone="danger" onSelect={trash}>
              {icon(<TrashIcon size={16} />)}
              Move to trash
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

export function RestoreButton({ pageId, title }: { pageId: string; title: string }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="fx-btn fx-btn-sm"
      disabled={pending}
      aria-label={`Restore ${title}`}
      onClick={() =>
        start(() =>
          orToast(`Could not restore ${title}.`, async () => {
            const result = await restorePageAction(pageId);
            if (result.error) throw new Error(result.error);
            toast(result.notice ?? `${title} is back.`, { tone: result.notice ? "info" : "success" });
          }),
        )
      }
    >
      Restore
    </button>
  );
}

/**
 * Move under another page of the same space, or to its top level; it lands last there. Where is the
 * suite's select, focused as the dialog opens: type to filter a space's hundreds of pages, the arrows,
 * and Enter.
 */
function MoveDialog({ open, setOpen, pageId, current, options }: { open: boolean; setOpen: (open: boolean) => void; pageId: string; current: string; options: Array<{ id: string; label: string }> }) {
  const where = useRef<HTMLSelectElement>(null);
  // The focus starts on the select's searchable field, so the first letter typed starts the search.
  // The field is the native select's sibling (SearchSelect.tsx); a phone keeps the native select.
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      const select = where.current;
      (select?.parentElement?.querySelector<HTMLElement>(".fx-select-trigger") ?? select)?.focus();
    });
    return () => clearTimeout(timer);
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent closeLabel="Close">
        <DialogTitle>Move page</DialogTitle>
        <ActionForm action={moveUnderAction} onError={toastRefusal("Could not move it.")} className="lib-stack" onSuccess={() => setOpen(false)}>
          <input type="hidden" name="pageId" value={pageId} />
          <Field label="Put it inside" hint="It lands last there. Drag it in the sidebar to put it in order.">
            <Select ref={where} name="parentId" defaultValue={current}>
              {options.map((o) => <option key={o.id || "top"} value={o.id}>{o.label}</option>)}
            </Select>
          </Field>
          <DialogFooter>
            {/* The other move, to another space, shows what goes with it and what it revokes before it happens: its own screen. */}
            <Link className="fx-btn fx-btn-ghost lib-foot-start" href={`/p/${pageId}/move`}>Move to another space</Link>
            <button type="submit" className="fx-btn fx-btn-primary">Move</button>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** "New page inside": a quiet button under the page, which opens the form in its place. */
export function NewPageInside({ spaceId, parentId }: { spaceId: string; parentId: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) box.current?.querySelector<HTMLInputElement>("input:not([type=hidden])")?.focus();
  }, [open]);
  if (!open) {
    return (
      <Button variant="ghost" size="sm" className="lib-quiet-btn" onClick={() => setOpen(true)}>
        <PlusIcon size={14} />
        New page inside
      </Button>
    );
  }
  return (
    <div
      ref={box}
      className="lib-new-inside"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          setOpen(false);
        }
      }}
    >
      <NewPageForm spaceId={spaceId} parentId={parentId} label="New page inside" />
      <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancel</Button>
    </div>
  );
}
