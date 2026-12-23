"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { buttonClass, Button, Field, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger, Tooltip } from "@/packages/brand/react/Popover";
import { copyText } from "@/packages/brand/react/copy";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { duplicatePageAction, moveOptionsAction, moveUnderAction, renamePageAction, restorePageAction, setFavouriteAction, trashPageAction } from "@/app/(app)/actions";
import { BriefcaseIcon, HistoryIcon, LinkIcon, MoreIcon, MoveIcon, PencilIcon, PlusIcon, StarIcon, TrashIcon } from "@/components/icons";
import { focusWhenDrawn } from "@/components/focus-when-drawn";
import { NewPageForm } from "@/components/pages/NewPageForm";
import { saveTyped } from "@/components/live/typed";
import { orToast, toastRefusal } from "@/components/settings/saved";
import { usePageAction, pressPageAction } from "@/components/pages/page-commands";
import { useFullWidth } from "@/components/pages/ReadLayout";

/** The page view's own controls. Each server action re-checks the person's right; these only draw. */

function useMatch(query: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const change = () => setOn(mql.matches);
    change();
    mql.addEventListener("change", change);
    return () => mql.removeEventListener("change", change);
  }, [query]);
  return on;
}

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
  trashDays: number;
  watch?: ReactNode;
  menuItems?: ReactNode;
  narrowItems?: ReactNode;
  subtitle?: ReactNode;
  extra?: ReactNode;
  history?: boolean;
  inside?: number;
  /** Just made in one step (`?new=1`): it opens with its title selected, ready to type over. */
  fresh?: boolean;
  state?: ReactNode;
  /** Just made from New page with its title typed (`?made=1`): the focus goes to its text, or its title where it has none to type into. */
  made?: "text" | "title";
  /** Whether the person may add pages to its space, so Duplicate is offered: the edit right, on a page not in the trash. */
  canDuplicate?: boolean;
  crumbs?: ReactNode;
  children?: ReactNode;
}

/**
 * A new page (`?made=1`) opens with the focus in its text once the editor is ready, or on its title where
 * there is no text. The address drops `made` at once, so a reload or Back does not move the focus again.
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

export function PageHead(props: PageHeadProps) {
  const { pageId, title, canEdit, actions, favourite } = props;
  const [editing, setEditing] = useState(canEdit && !!props.fresh);
  const [moving, setMoving] = useState(false);
  usePageAction("rename", () => setEditing(true), canEdit);
  usePageAction("move", () => setMoving(true), canEdit);
  useArrival(props.made);
  return (
    <>
      <div className="lib-pagebar">
        {props.crumbs}
        {actions && (
          <div className="lib-head-actions lib-bar-actions">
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
            <PageMenu {...props} onRename={() => setEditing(true)} onMove={() => setMoving(true)} />
            {props.extra}
          </div>
        )}
      </div>
      <header className="lib-doc-head">
        <div className="lib-doc-title-row">
          <h1 className="lib-doc-title">
            <PageTitle pageId={pageId} title={title} canEdit={canEdit} editing={editing} setEditing={setEditing} fresh={props.fresh} />
          </h1>
          {props.state && <span className="lib-doc-state">{props.state}</span>}
        </div>
        {props.subtitle && <p className="lib-doc-desc">{props.subtitle}</p>}
        {props.children}
      </header>
      {canEdit && <MoveDialog open={moving} setOpen={setMoving} pageId={pageId} />}
    </>
  );
}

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

const pressAction = (name: string) => void pressPageAction(name);
const hasAction = (name: string) => typeof document !== "undefined" && document.querySelector(`[data-page-action="${name}"]`) !== null;

/** Mounted when More actions opens. Read the actual editor width decision, including a docked comments column. */
function MarkdownViewItem() {
  if (typeof document === "undefined") return null;
  const button = document.querySelector<HTMLButtonElement>(".lib-page-view .lib-reading-card [data-view-switch]");
  if (!button || getComputedStyle(button).display !== "none") return null;
  return (
    <MenuItem onSelect={() => button.click()}>
      {icon(<Icon name="code-xml" />)}
      Show Markdown
    </MenuItem>
  );
}

function PageMenu({ pageId, title, canEdit, favourite, spaceHref, trashDays, menuItems, narrowItems, inside = 0, canDuplicate = canEdit, onRename, onMove }: PageHeadProps & { onRename: () => void; onMove: () => void }) {
  const narrow = useNarrow();
  const tight = useMatch("(max-width: 1279px)");
  const room = (narrow || tight) && hasAction("room");
  const router = useRouter();
  const [, start] = useTransition();
  const width = useFullWidth();
  const confirm = useConfirm();

  // Nothing to confirm (undo in place of confirm): the trash keeps it for `trashDays`, and the toast's Undo brings it
  // back. The toast names what went and how many went with it.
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
              toast(back.notice ?? `${title} is back where it was.`, { tone: back.notice ? "info" : "success" });
              void focusWhenDrawn(() => document.querySelector<HTMLElement>(".lib-page-view .lib-title[tabindex]"));
            }),
        },
      });
    }));
  usePageAction("trash", trash, canEdit);
  const copyLink = () =>
    void copyText(`${window.location.origin}/p/${pageId}`).then((ok) =>
      ok ? toast("Link copied.", { description: "It opens this page for anyone who can already read it.", tone: "success" }) : toast("The link could not be copied.", { description: `${window.location.origin}/p/${pageId}`, tone: "danger" }),
    );
  usePageAction("copy-link", copyLink);
  const duplicate = () =>
    start(() => orToast("Could not duplicate it.", async () => {
      if ((await saveTyped(confirm)) === null) return;
      const result = await duplicatePageAction(pageId);
      if (result?.error) throw new Error(result.error);
    }));
  usePageAction("duplicate", duplicate, canDuplicate);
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
            <div role="separator" className="fx-menu-sep" />
          </>
        )}
        {room && (
          <>
            <MenuItem onSelect={() => pressAction("room")}>
              {icon(<BriefcaseIcon />)}
              Add to a room
            </MenuItem>
            <div role="separator" className="fx-menu-sep" />
          </>
        )}
        <MenuItem onSelect={copyLink}>
          {icon(<LinkIcon />)}
          Copy link
        </MenuItem>
        <MarkdownViewItem />
        {width && (
          <MenuItem onSelect={() => width.setFull(!width.full)}>
            {icon(<Icon name={width.full ? "minimize-2" : "arrow-right-left"} />)}
            {width.full ? "Page width" : "Full width"}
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
            <MenuItem onSelect={onMove}>
              {icon(<MoveIcon />)}
              Move
            </MenuItem>
          </>
        )}
        {menuItems}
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

function MoveDialog({ open, setOpen, pageId }: { open: boolean; setOpen: (open: boolean) => void; pageId: string }) {
  const where = useRef<HTMLSelectElement>(null);
  const [destinations, setDestinations] = useState<Awaited<ReturnType<typeof moveOptionsAction>> | null>(null);
  useEffect(() => {
    setDestinations(null);
    if (!open) return;
    let live = true;
    void moveOptionsAction(pageId).then(
      (result) => live && setDestinations(result),
      () => live && setDestinations({ error: "Could not load destinations. Reopen Move to try again." }),
    );
    return () => { live = false; };
  }, [open, pageId]);
  // The focus starts on the select's searchable field, so the first letter typed starts the search.
  // The field is the native select's sibling (SearchSelect.tsx); a phone keeps the native select.
  useEffect(() => {
    if (!open || !destinations || "error" in destinations) return;
    const timer = setTimeout(() => {
      const select = where.current;
      (select?.parentElement?.querySelector<HTMLElement>(".fx-select-trigger") ?? select)?.focus();
    });
    return () => clearTimeout(timer);
  }, [open, destinations]);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent closeLabel="Close">
        <DialogTitle>Move page</DialogTitle>
        {!destinations ? (
          <p role="status">Loading destinations…</p>
        ) : "error" in destinations ? (
          <p role="alert">{destinations.error}</p>
        ) : (
          <ActionForm action={moveUnderAction} onError={toastRefusal("Could not move it.")} className="lib-stack" onSuccess={() => setOpen(false)}>
            <input type="hidden" name="pageId" value={pageId} />
            <Field label="Put it inside" hint="It lands last there. Drag it in the sidebar to put it in order.">
              <Select ref={where} name="parentId" defaultValue={destinations.current}>
                {destinations.options.map((o) => <option key={o.id || "top"} value={o.id}>{o.label}</option>)}
              </Select>
            </Field>
            <DialogFooter>
              <Link className="fx-btn fx-btn-ghost lib-foot-start" href={`/p/${pageId}/move`}>Move to another space</Link>
              <button type="submit" className="fx-btn fx-btn-primary">Move</button>
            </DialogFooter>
          </ActionForm>
        )}
      </DialogContent>
    </Dialog>
  );
}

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
