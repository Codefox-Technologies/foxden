"use client";

import { attempt } from "@/lib/ui/attempt";
import { RemindMe } from "./RemindMe";
import { Repeat } from "./Repeat";

import { ChangedField, RecordPresence, type EditConflict } from "@/components/live/Presence";

import Link from "next/link";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Archive, ArchiveRestore, Calendar, ChevronDown, ChevronRight, Copy, Eye, EyeOff, FolderInput, Link as LinkIcon, Lock, MoreHorizontal, Pencil, Plus, Repeat as RepeatIcon, SlidersHorizontal, UserPlus } from "lucide-react";
import { UNDO_REQUEST, UNDO_TOAST } from "@/lib/ui/undo-keys";
import { Menu, MenuContent, MenuItem, MenuTrigger, Tooltip } from "@/packages/brand/react/Popover";
import { AvatarStack } from "@/packages/brand/react/Avatar";
import { AgentTag, Face } from "@/components/people/Who";
import { ICON, ICON_SM } from "@/components/ui/icons";
import type { FieldDef, Id, RecordRow } from "@/lib/core/types";
import { isLinkField } from "@/lib/ui/field-kinds";
import { resolveCard, type CardBlock, type CardItem, type CardTab, type ResolvedSection } from "@/lib/core/card/layout";
import { asStrings, usePreference } from "@/components/shell/preferences";
import { prefKey } from "@/lib/core/preferences/keys";
import { BodyEditor, CustomiseBar, HeaderEditor, SavedStrip, TAB_WORDS, TabsEditor, useCardLayout } from "./CardCustomise";
import type { RecordCardData } from "@/lib/ui/record-card";
import { AiValueMeta } from "./AiValueMeta";
import type { RowResult } from "@/lib/ui/record-actions";
import type { UiState } from "@/lib/ui/run";
import { patchRow, settle } from "@/lib/ui/optimistic";
import { stagesOf } from "@/lib/ui/filter-facets";
import { ContactLink, contactText, FieldValue } from "@/components/fields/FieldValue";
import { FieldEditor, FloatingEditor, floats } from "@/components/fields/FieldEditor";
import { isInlineEditable } from "@/components/fields/format";
import { formatDateTime, formatRelativeTime } from "@codefox/shared/format/index.ts";
import { toast } from "@/packages/brand/react/Toaster";
import { copyText } from "@/packages/brand/react/copy";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { FieldIcon } from "./field-icons";
import { LinkPicker, type LinkApi } from "@/components/fields/LinkPicker";
import { ColourDot } from "@/components/fields/ColourDot";
import { isLinkCell, type LinkCell } from "@/lib/ui/link-chips";
import { tracked } from "@/lib/ui/in-flight";
import { useInBrowser } from "@/components/fields/LocalTime";
import { editLinkAction, linkListAction, searchLinkTargetsAction, setShownToClientAction } from "@/app/(work)/actions";

const LINK_API: LinkApi = { search: searchLinkTargetsAction, list: linkListAction, edit: tracked(editLinkAction) };
import { SubItems } from "./SubItems";
import { MoveToBoard } from "./MoveToBoard";
import { rolesOf } from "@/lib/core/roles";

/**
 * Every edit carries the version the card was read at, so a stale card is refused and shows the newer version.
 * A card narrower than SPLIT_MIN folds the fields into an "Info" tab.
 */
export interface RecordCardApi {
  saveCell: (input: { recordId: Id; expectedVersion: number; column: string; value: unknown }) => Promise<RowResult>;
  moveStage: (input: { recordId: Id; statusField: string; stage: string; expectedVersion?: number }) => Promise<RowResult>;
  setArchived: (input: { recordId: Id; archived: boolean }) => Promise<UiState<RecordRow & { bookingClash?: string }>>;
  createRecord?: (input: { board: string; title: string; parentId: Id }) => Promise<UiState<RecordRow>>;
  duplicate?: (input: { recordId: Id; withUpdates?: boolean }) => Promise<UiState<{ record: RecordRow; cleared: string[] }>>;
  opened?: (row: RecordRow) => void;
}

export interface RecordCardSlots {
  activity?: ReactNode; comments?: ReactNode; files?: ReactNode; followers?: ReactNode; time?: ReactNode; documents?: ReactNode;
  sla?: ReactNode; heldEmails?: ReactNode; approvals?: ReactNode;
  pages?: ReactNode;
  signatures?: ReactNode;
  counts?: { updates?: number; files?: number };
}

type Props = {
  data: RecordCardData;
  api: RecordCardApi;
  /** Told about every row the server hands back, so the board behind the card stays in step. */
  onChange?: (row: RecordRow) => void;
  slots?: RecordCardSlots;
  hideTitle?: boolean;
  /** The heading element for the title: the drawer passes its DialogTitle, so the dialog is named by it. A record's own page has it as the page's. */
  titleAs?: ComponentType<ComponentProps<"h2">>;
  actions?: ReactNode;
  close?: ReactNode;
  nav?: ReactNode;
  /** Opens a related record (a sub-item, a link, the parent) here rather than on its own page: the drawer's. */
  onOpenRecord?: (id: Id) => void;
  /** Null: the card's first. */
  tab?: Tab | null;
  onTab?: (tab: Tab) => void;
  onLayout?: () => void;
  onReread: () => void;
  stale?: boolean;
};

export type Tab = CardTab | "info";
/** Kinds the card draws as the table does; dates stay written out. */
const CELL_KINDS = new Set<FieldDef["type"]>(["status", "select", "person", "people", "rating", "email", "phone", "url"]);
const TAB_LABEL: Record<Tab, string> = { ...TAB_WORDS, info: "Info" };
const DATE_KINDS = new Set<FieldDef["type"]>(["date", "datetime", "date_range"]);
/** Below this width the card is one column of tabs (fields under "Info"); above it, fields beside Updates. */
const SPLIT_MIN = 820;

function Slot({ title, children, lane, className }: { title: string; children?: ReactNode; lane: string; className?: string }) {
  return (
    <section className={`sx-rec-section${className ? ` ${className}` : ""}`} aria-label={title} data-slot={title.toLowerCase()}>
      {children ?? <div className="wl-slot">{title} will appear here once the record-card backend ({lane}) lands.</div>}
    </section>
  );
}

/**
 * The card's own width, not the window's breakpoints. Measured on mount and on window resize: a ResizeObserver
 * on the card fed back into the layout it measures and locked the page.
 */
function useWide(ref: RefObject<HTMLElement | null>): boolean {
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0, tries = 0;
    // A card opened by link can mount before its drawer is shown, with no width yet: look again on the next frames
    // until it has one.
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setWide(w >= SPLIT_MIN);
      else if (tries++ < 120) frame = requestAnimationFrame(measure);
    };
    const onResize = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    measure();
    window.addEventListener("resize", onResize);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("resize", onResize); };
  }, [ref]);
  return wide;
}

/** Kinds whose editor is typed into: a refusal keeps what was typed, in its editor, with the reason under it. */
const TYPED = new Set<FieldDef["type"]>(["text", "email", "phone", "url", "long_text", "number", "percent", "rating", "duration", "currency"]);

export function RecordCard({ data, api, onChange, slots, titleAs, actions, close, nav, onOpenRecord, tab: heldTab, onTab, onLayout, onReread, stale = false }: Props) {
  const { defs, people, teams, board } = data;
  const [row, setRow] = useState<RecordRow>(data.record);
  const [conflict, setConflict] = useState<EditConflict | null>(null);
  const [editing, setEditingState] = useState<string | null>(null);
  const editingRef = useRef<string | null>(null);
  const setEditing = (key: string | null) => { editingRef.current = key; setEditingState(key); };
  const [refused, setRefused] = useState<{ key: string; value: unknown; message: string } | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(flashTimer.current), []);
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  const [repeating, setRepeating] = useState(false);
  const confirm = useConfirm();
  const anchors = useRef<Record<string, HTMLElement | null>>({});
  const shell = useRef<HTMLElement>(null);
  const wide = useWide(shell);
  const [ownTab, setOwnTab] = useState<Tab | null>(null);
  const setTab = (t: Tab) => { setOwnTab(t); onTab?.(t); };
  // Resolved against the fields this reader sees; the draft stands in while customising.
  const cz = useCardLayout(data, onLayout);
  const card = resolveCard(cz.layout, defs);
  // Kept on the server per person and board.
  const foldKey = prefKey("card_folds", board.key);
  const [foldList, setFoldList] = usePreference<string[]>(foldKey, data.folds, { fallback: [], legacy: `sechura:card-folds:${board.key}`, parse: asStrings, empty: (v) => !v.length });
  const folded = useMemo<ReadonlySet<string>>(() => new Set(foldList), [foldList]);
  const toggleFold = (name: string) => {
    const next = new Set(folded);
    if (next.has(name)) next.delete(name); else next.add(name);
    setFoldList([...next]);
  };
  const [showHidden, setShowHidden] = useState(false);
  const canEdit = data.canEdit && !row.archivedAt;
  const here = useInBrowser();
  // Link fields as chips; a link edit answers with its field's new cell (O-72), a reload with the card's links.
  const cellsOf = (links: RecordCardData["links"]) => Object.fromEntries(Object.entries(links).map(([k, ls]) => [k, { items: ls.map((l) => ({ ...l, colour: null })), total: ls.length }])) as Record<string, LinkCell>;
  const [linkCells, setLinkCells] = useState<Record<string, LinkCell>>(() => cellsOf(data.links));
  useEffect(() => { setLinkCells(cellsOf(data.links)); }, [data.links]); // eslint-disable-line react-hooks/exhaustive-deps
  // A newer copy from a live update replaces the row, unless a field is open for editing
  // (that save then meets the version check and shows the newer value).
  const applied = useRef(data.record);
  const pending = useRef<Promise<RecordRow> | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (saving || editing !== null || applied.current === data.record) return;
    applied.current = data.record;
    // Derived fields can change without incrementing the record version.
    setRow((current) => data.record.version >= current.version ? data.record : current);
  }, [data.record, editing, saving]);
  // The status the deadline is tracked against once a person has chosen it; until then the first at the top,
  // else the board's first.
  const roles = rolesOf(defs);
  const doneBy = (roles.chosen.deadlineStatus || roles.chosen.status ? roles.deadline.status : null)
    ?? card.header.find((f) => f.type === "status") ?? defs.fields.find((f) => f.type === "status" && !f.archivedAt) ?? null;

  /**
   * The keyboard goes back to what opened the edit, unless the person already put it somewhere else. A picker is
   * anchored to its row, not its button, so the popover's own return finds nothing focusable.
   */
  function endEdit() {
    const key = editingRef.current;
    setEditing(null);
    setRefused(null);
    if (!key) return;
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (now && now !== document.body && now.isConnected) return;
      const at = anchors.current[key];
      const home = key === "title" ? shell.current?.querySelector<HTMLElement>(".sx-rec-title-btn")
        : at?.querySelector<HTMLElement>(".sx-link-edit") ?? at?.querySelector<HTMLElement>("button, a[href], input");
      home?.focus({ preventScroll: true });
    });
  }

  // Keep the next edit visible while the first is in flight. Only our own successful
  // writes advance the expected version. A different person's edit still conflicts.
  function commit(column: string, value: unknown, stage = false) {
    endEdit();
    const same = column === "title" ? value === row.title : JSON.stringify(value ?? null) === JSON.stringify(row.values[column] ?? null);
    if (same) return;
    setRow((current) => patchRow(current, column, value));
    setSaving(true);
    const previous = pending.current ?? Promise.resolve(row);
    const write: Promise<RecordRow> = previous.then(async (before) => {
      const input = { recordId: before.id, expectedVersion: before.version };
      const res: RowResult = await (stage
        ? api.moveStage({ ...input, statusField: column, stage: String(value) })
        : api.saveCell({ ...input, column, value })
      ).catch(() => ({ error: "Couldn’t confirm the save. Check your connection and try again." }));
      const result = settle(before, res);
      if (pending.current === write) setRow(result.row);
      if (result.row !== before) onChange?.(result.row);
      const f = defs.fields.find((x) => x.key === column);
      if (res.ok) {
        clearTimeout(flashTimer.current);
        setFlash(column);
        flashTimer.current = setTimeout(() => setFlash(null), 900);
      } else if (res.code === "version_conflict" && res.current) {
        setConflict({ row: res.current, column, value, stage });
      } else if (res.code !== "version_conflict" && (column === "title" || (f && TYPED.has(f.type)))) {
        setRefused({ key: column, value, message: res.error ?? "That wasn't saved." });
        setEditing(column);
      } else if (result.toast) toast(result.toast.message, { tone: result.toast.tone });
      return res.ok ? result.row : before;
    }).finally(() => {
      if (pending.current === write) { pending.current = null; setSaving(false); }
    });
    pending.current = write;
    return write;
  }

  function move(f: FieldDef, stageKey: string) {
    return commit(f.key, stageKey, true);
  }

  async function archive(archived: boolean) {
    if (archived && !(await confirm({ title: `Archive ${row.displayId}?`, message: "It leaves every view. You can restore it from Trash or its own page.", confirmLabel: "Archive" }))) return;
    setBusy(true);
    const res = await attempt(api.setArchived({ recordId: row.id, archived }));
    setBusy(false);
    if (res.ok && res.data) {
      setRow(res.data); onChange?.(res.data); toast(archived ? `${row.displayId} archived.` : `${row.displayId} restored.`, {
        tone: "success", id: UNDO_TOAST, description: res.data.bookingClash, action: { label: "Undo", onClick: () => window.dispatchEvent(new Event(UNDO_REQUEST)) },
      });
      // Restore leaves with its banner; the keyboard stays on the card rather than falling to the page.
      requestAnimationFrame(() => { if (!shell.current?.contains(document.activeElement)) shell.current?.focus({ preventScroll: true }); });
    } else toast(res.error ?? "That didn't work.", { tone: "danger" });
  }

  async function showToClient(shown: boolean) {
    setBusy(true);
    const res = await attempt(setShownToClientAction({ recordId: row.id, shown }));
    setBusy(false);
    if (!res.ok || !res.data) return void toast(res.error ?? "That didn't work.", { tone: "danger" });
    setRow(res.data);
    onChange?.(res.data);
    toast(shown ? (data.client!.open ? `${row.displayId} is shown to ${data.client!.name}.` : `${row.displayId} is no longer hidden. The board's client portal settings still keep it out.`) : `${row.displayId} is hidden from ${data.client!.name}.`, {
      tone: "success", action: { label: "Undo", onClick: () => window.dispatchEvent(new Event(UNDO_REQUEST)) },
    });
  }

  async function duplicate(withUpdates: boolean) {
    if (!api.duplicate) return;
    setBusy(true);
    const res = await attempt(api.duplicate({ recordId: row.id, withUpdates }));
    setBusy(false);
    if (!res.ok || !res.data) return void toast(res.error ?? "That didn't work.", { tone: "danger" });
    const { record: made, cleared } = res.data;
    toast(`${made.displayId} is a copy of ${row.displayId}.`, {
      tone: "success", id: UNDO_TOAST, description: cleared.length ? `Not copied, because each must be unique: ${cleared.join(", ")}.` : undefined,
      action: { label: "Undo", onClick: () => window.dispatchEvent(new Event(UNDO_REQUEST)) },
    });
    api.opened?.(made);
  }

  function copyLink() {
    // Over plain HTTP there is no navigator.clipboard: say what happened either way.
    const url = `${window.location.origin}/records/${row.id}`;
    void copyText(url).then((ok) => (ok ? toast("Link copied.", { tone: "success" }) : toast("The link wasn't copied. Copy it from here:", { tone: "danger", description: url })));
  }

  /** A related record: in the drawer it opens here; elsewhere its page. */
  const openRelated = (id: Id) => (e: MouseEvent) => {
    if (!onOpenRecord || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    onOpenRecord(id);
  };

  const refusal = (key: string) => refused?.key === key ? <p className="sx-prop-error" role="alert">{refused.message}</p> : null;
  const editor = (f: FieldDef, onCommit: (v: unknown) => void = (v) => void commit(f.key, v)) => (
    <FieldEditor autoFocus={f.type !== "checkbox"} key={refused?.key === f.key ? "refused" : "edit"} field={f} value={refused?.key === f.key ? refused.value : row.values[f.key] ?? null} defs={defs} people={people} teams={teams}
      onCommit={onCommit} onCancel={endEdit} />
  );
  const floating = (f: FieldDef, onCommit?: (v: unknown) => void) => editing === f.key && (
    <FloatingEditor anchorRef={{ current: anchors.current[f.key] ?? null }} label={`Edit ${f.name}`} onCancel={endEdit}>
      {editor(f, onCommit)}
      {refusal(f.key)}
    </FloatingEditor>
  );
  // A contact has two actions. The link needs its own tab stop outside the edit button.
  function display(f: FieldDef) {
    const value = row.values[f.key] ?? null;
    const kind = f.type;
    if ((kind === "email" || kind === "phone" || kind === "url") && typeof value === "string" && value) {
      return { value: <span className="sx-contact-text">{contactText({ kind, value })}</span>, link: <ContactLink kind={kind} value={value} /> };
    }
    return { value: <FieldValue field={f} value={value} defs={defs} people={people} teams={teams} ai={row.ai?.[f.key]} cell={CELL_KINDS.has(f.type)} /> };
  }
  const flashOf = (key: string) => (flash === key || undefined);
  const Title = titleAs ?? "h1";
  const canMenu = data.canArchive || data.canEdit || !!api.duplicate || !!data.customise;

  const bar = (
    <div className="sx-rec-bar">
      {nav}
      <nav className="sx-rec-crumbs" aria-label="Where this is">
        <Link href={`/b/${board.key}`} className="sx-rec-board" title={board.name}>{board.name}</Link>
        {data.parent && (<>
          <ChevronRight size={14} strokeWidth={1.75} aria-hidden className="sx-rec-crumb-sep" />
          <Link href={`/records/${data.parent.id}`} className="sx-rec-board" onClick={openRelated(data.parent.id)} title={`${data.parent.displayId} ${data.parent.title}`}>
            <span className="wl-cell-id">{data.parent.displayId}</span> {data.parent.title}
          </Link>
        </>)}
        <ChevronRight size={14} strokeWidth={1.75} aria-hidden className="sx-rec-crumb-sep" />
        <span className="wl-cell-id sx-rec-id">{row.displayId}</span>
      </nav>
      <span className="wl-spacer" />
      {slots?.followers}
      <RemindMe key={row.id} recordId={row.id} />
      <span className="sx-rec-bar-sep" aria-hidden />
      <Tooltip content="Copy link"><button type="button" className="sx-icon-btn" aria-label="Copy link" onClick={copyLink}><LinkIcon {...ICON} aria-hidden /></button></Tooltip>
      {actions}
      {canMenu && (
        <Menu>
          <MenuTrigger className="sx-icon-btn" aria-label="More actions" title="More actions"><MoreHorizontal {...ICON} aria-hidden /></MenuTrigger>
          <MenuContent align="end">
            <MenuItem onSelect={copyLink}><LinkIcon {...ICON_SM} aria-hidden />Copy link</MenuItem>
            {api.duplicate && data.canEdit && <MenuItem disabled={busy} onSelect={() => void duplicate(false)}><Copy {...ICON_SM} aria-hidden />Duplicate</MenuItem>}
            {api.duplicate && data.canEdit && <MenuItem disabled={busy} onSelect={() => void duplicate(true)}><Copy {...ICON_SM} aria-hidden />Duplicate with updates</MenuItem>}
            {data.canEdit && !row.archivedAt && <MenuItem disabled={busy} onSelect={() => setMoving(true)}><FolderInput {...ICON_SM} aria-hidden />Move to board…</MenuItem>}
            {data.canEdit && !row.archivedAt && <MenuItem disabled={busy} onSelect={() => setRepeating(true)}><RepeatIcon {...ICON_SM} aria-hidden />Repeat…</MenuItem>}
            {data.customise && !cz.customising && <MenuItem disabled={stale} onSelect={cz.start}><SlidersHorizontal {...ICON_SM} aria-hidden />Customise card</MenuItem>}
            {data.canArchive && (row.archivedAt
              ? <MenuItem disabled={busy} onSelect={() => void archive(false)}><ArchiveRestore {...ICON_SM} aria-hidden />Restore</MenuItem>
              : <MenuItem tone="danger" disabled={busy} onSelect={() => void archive(true)}><Archive {...ICON_SM} aria-hidden />Archive</MenuItem>)}
          </MenuContent>
        </Menu>
      )}
      {close}
    </div>
  );

  const title = editing === "title" && canEdit ? (
    <TitleEditor key={refused?.key === "title" ? "refused" : "edit"} initial={refused?.key === "title" ? String(refused.value) : row.title}
      error={refused?.key === "title" ? refused.message : undefined} onSave={(v) => void commit("title", v)} onCancel={endEdit} />
  ) : (
    <Title className="sx-rec-title" data-flash={flashOf("title")}>
      {canEdit ? (
        <button type="button" className="sx-rec-title-btn" title="Rename" onClick={() => setEditing("title")}>
          {row.title}<Pencil className="sx-rec-title-pen" size={16} strokeWidth={1.75} aria-hidden />
        </button>
      ) : row.title}
    </Title>
  );

  const statusPill = (f: FieldDef) => {
    const choice = f.type === "select" ? (f.options.choices ?? []).find((c) => c.id === row.values[f.key]) : undefined;
    const st = f.type === "select" ? (choice ? { label: choice.label, colour: choice.colour ?? "grey" } : undefined) : stagesOf(defs, f).find((s) => s.key === row.values[f.key]);
    const label = st?.label ?? "Not set";
    const open = editing === f.key;
    const editable = canEdit && (f.type === "select" ? isInlineEditable(f) : !f.readOnly);
    return (
      <div key={f.id} className="sx-fact">
        <span className="sx-fact-label" id={`sx-fact-${f.key}`}>{f.name}</span>
        <span ref={(el) => { anchors.current[f.key] = el; }} className="sx-fact-value">
          {editable ? (
            <button type="button" className="sx-status-pill" data-colour={st?.colour ?? "grey"} data-empty={!st || undefined} data-flash={flashOf(f.key)}
              aria-labelledby={`sx-fact-${f.key} sx-pill-${f.key}`} aria-haspopup="listbox" aria-expanded={open} onClick={() => setEditing(open ? null : f.key)}>
              <span id={`sx-pill-${f.key}`}>{label}</span><ChevronDown size={16} strokeWidth={2} aria-hidden />
            </button>
          ) : (
            <span className="sx-status-pill" data-colour={st?.colour ?? "grey"} data-empty={!st || undefined} aria-labelledby={`sx-fact-${f.key}`}>{label}</span>
          )}
        </span>
        {f.type === "select" ? floating(f) : floating(f, (v) => void (typeof v === "string" ? move(f, v) : endEdit()))}
      </div>
    );
  };

  const peopleFact = (f: FieldDef) => {
    const raw = row.values[f.key];
    const ids = (Array.isArray(raw) ? raw : raw ? [raw] : []) as Id[];
    const named = ids.map((id) => { const p = people.find((x) => x.id === id); return { id, name: p?.name ?? "Someone", agent: p?.kind === "agent" }; });
    const open = editing === f.key;
    const editable = canEdit && isInlineEditable(f);
    const face = named.length === 1 ? <span className="sx-people-one"><Face name={named[0]!.name} agent={named[0]!.agent} size="sm" />{named[0]!.name}{named[0]!.agent && <AgentTag compact />}</span>
      : named.length ? <AvatarStack people={named} max={4} size="sm" /> : (
      <span className="sx-people-empty"><span className="sx-people-ring" aria-hidden><UserPlus size={16} strokeWidth={1.75} aria-hidden /></span>{editable ? "Assign" : "Nobody"}</span>
    );
    const names = named.map((p) => p.name).join(", ") || "nobody";
    return (
      <div className="sx-fact">
        <span className="sx-fact-label" aria-hidden>{f.name}</span>
        <span ref={(el) => { anchors.current[f.key] = el; }} className="sx-fact-value">
          {editable ? (
            <button type="button" className="sx-people-btn" data-flash={flashOf(f.key)} aria-label={`${f.name}: ${names}`} title={named.length ? names : `Choose ${f.name.toLowerCase()}`}
              aria-haspopup="listbox" aria-expanded={open} onClick={() => setEditing(open ? null : f.key)}>
              {face}
            </button>
          ) : <span className="sx-people-btn" role="img" aria-label={`${f.name}: ${names}`} title={names}>{face}</span>}
        </span>
        {floating(f)}
      </div>
    );
  };

  const dateFact = (f: FieldDef) => {
    const raw = row.values[f.key] as string | { start: string; end: string } | null | undefined;
    const end = !raw ? null : typeof raw === "string" ? raw : raw.end;
    const stage = doneBy ? stagesOf(defs, doneBy).find((st) => st.key === row.values[doneBy.key]) : undefined;
    const finished = stage?.category === "done" || stage?.category === "cancelled" || !!row.archivedAt;
    const due = end ? new Date(end.length === 10 ? `${end}T23:59:59` : end) : null;
    const left = due && here ? due.getTime() - Date.now() : null; // "tomorrow" is the reader's, not the server's
    const tone = left === null || finished ? undefined : left < 0 ? "late" : left < 2 * 86_400_000 ? "soon" : undefined;
    const open = editing === f.key;
    const editable = canEdit && isInlineEditable(f);
    const body = (<>
      <Calendar size={16} strokeWidth={1.75} aria-hidden />
      {raw ? <FieldValue field={f} value={raw} defs={defs} people={people} teams={teams} /> : <span className="sx-date-empty">{editable ? "Set a date" : "No date"}</span>}
      {due && tone && <span className="sx-date-rel">{tone === "late" ? "overdue" : end!.length === 10
        // A day counts in days ("tomorrow"), not in the hours left to its midnight.
        ? new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(Math.round((due.getTime() - new Date().setHours(23, 59, 59, 0)) / 86_400_000), "day")
        : formatRelativeTime(due)}</span>}
    </>);
    return (
      <div className="sx-fact">
        <span className="sx-fact-label" id={`sx-fact-${f.key}`}>{f.name}</span>
        <span ref={(el) => { anchors.current[f.key] = el; }} className="sx-fact-value">
          {editable ? (
            <button type="button" className="sx-date-btn" data-tone={tone} data-flash={flashOf(f.key)} aria-labelledby={`sx-fact-${f.key} sx-date-${f.key}`}
              aria-haspopup="dialog" aria-expanded={open} onClick={() => setEditing(open ? null : f.key)}>
              <span id={`sx-date-${f.key}`} className="sx-date-text">{body}</span>
            </button>
          ) : <span className="sx-date-btn" data-tone={tone} aria-labelledby={`sx-fact-${f.key}`}><span className="sx-date-text">{body}</span></span>}
        </span>
        {floating(f)}
      </div>
    );
  };

  const valueFact = (f: FieldDef) => {
    const open = editing === f.key;
    const editable = canEdit && isInlineEditable(f);
    const { value, link } = display(f);
    return (
      <div className="sx-fact" data-type={f.type}>
        <span className="sx-fact-label" id={`sx-fact-${f.key}`}>{f.name}</span>
        <span ref={(el) => { anchors.current[f.key] = el; }} className="sx-fact-value">
          {editable && f.type === "checkbox" ? <label className="sx-fact-btn sx-fact-check">{editor(f)}</label>
            : editable ? (
              <button type="button" className="sx-fact-btn" data-flash={flashOf(f.key)} aria-labelledby={`sx-fact-${f.key} sx-factv-${f.key}`}
                aria-haspopup="dialog" aria-expanded={open} onClick={() => setEditing(open ? null : f.key)}>
                <span id={`sx-factv-${f.key}`} className="sx-fact-text">{value}</span>
              </button>
            ) : <span className="sx-fact-btn" aria-labelledby={`sx-fact-${f.key}`}><span className="sx-fact-text">{value}</span></span>}
          {link}
        </span>
        {editable && f.type !== "checkbox" && editing === f.key && (
          <FloatingEditor anchorRef={{ current: anchors.current[f.key] ?? null }} label={`Edit ${f.name}`} onCancel={endEdit}>
            {/* A typed editor (text, number) is inline in the pane; floating from the top it takes the focus once its panel shows. */}
            {floats(f) ? editor(f) : <FocusFirst>{editor(f)}</FocusFirst>}
            {refusal(f.key)}
          </FloatingEditor>
        )}
      </div>
    );
  };

  const linkFact = (f: FieldDef) => {
    const cell = linkCells[f.key];
    const chips = cell?.items ?? [];
    const editable = canEdit && !f.readOnly && !f.conversionId;
    return (
      <div className="sx-fact" data-type={f.type}>
        <span className="sx-fact-label" id={`sx-fact-${f.key}`}>{f.name}</span>
        <span ref={(el) => { anchors.current[f.key] = el; }} className="sx-fact-value sx-fact-links" data-flash={flashOf(f.key)}>
          {chips.length ? (
            <ul className="sx-rec-links" aria-labelledby={`sx-fact-${f.key}`}>
              {chips.slice(0, 3).map((l) => (
                <li key={l.id}><Link className="sx-rec-link" href={`/records/${l.id}`} onClick={openRelated(l.id)} title={`${l.boardName ? l.boardName + " · " : ""}${l.displayId} ${l.title}`}>
                  <span className="wl-cell-id">{l.boardName && `${l.boardName} · `}{l.displayId}</span> {l.title}
                </Link></li>
              ))}
              {(cell?.total ?? 0) > Math.min(3, chips.length) && <li className="sx-rec-link-more">+{cell!.total - Math.min(3, chips.length)}</li>}
            </ul>
          ) : <span className="sx-date-empty">None</span>}
          {editable && (
            <button type="button" className="sx-link-edit" aria-labelledby={`sx-fact-${f.key}`} aria-expanded={editing === f.key} title={`Change ${f.name.toLowerCase()}`}
              onClick={() => setEditing(editing === f.key ? null : f.key)}><Plus size={14} strokeWidth={2} aria-hidden /></button>
          )}
        </span>
        {editable && editing === f.key && linkPicker(f)}
      </div>
    );
  };

  const factOf = (f: FieldDef): ReactNode => (f.type === "status" || f.type === "select" ? statusPill(f)
    : f.type === "person" || f.type === "people" ? peopleFact(f)
    : DATE_KINDS.has(f.type) ? dateFact(f)
    : isLinkField(f) ? linkFact(f)
    : valueFact(f));

  /** What the record's client sees of it. */
  const clientFact = (client: NonNullable<RecordCardData["client"]>) => {
    const hidden = !!row.clientHidden;
    const body = <span className="sx-date-text">{hidden || !client.open ? <EyeOff size={16} strokeWidth={1.75} aria-hidden /> : <Eye size={16} strokeWidth={1.75} aria-hidden />}
      {hidden ? `Hidden from ${client.name}` : client.open ? `${client.name} sees this` : "Not in the client portal yet"}</span>;
    return (
      <div className="sx-fact">
        <span className="sx-fact-label" id="sx-fact-client">Client</span>
        <span className="sx-fact-value">
          {client.may ? (
            <Menu>
              <MenuTrigger className="sx-date-btn" disabled={busy}>{body}</MenuTrigger>
              <MenuContent align="start" aria-labelledby="sx-fact-client">
                {hidden ? <MenuItem onSelect={() => void showToClient(true)}><Eye {...ICON_SM} aria-hidden />Show to {client.name}</MenuItem>
                  : <MenuItem onSelect={() => void showToClient(false)}><EyeOff {...ICON_SM} aria-hidden />Hide from {client.name}</MenuItem>}
              </MenuContent>
            </Menu>
          ) : <span className="sx-date-btn">{body}</span>}
        </span>
      </div>
    );
  };

  const head = (
    <header className="sx-rec-head">
      {bar}
      {!stale && <RecordPresence record={row.id} field={editing === "title" ? "title" : defs.fields.find((f) => f.key === editing)?.id} />}
      {conflict && conflict.row.id === row.id && <ChangedField conflict={conflict} people={people} take={() => setConflict(null)}
        keep={() => { setConflict(null); commit(conflict.column, conflict.value, conflict.stage); }} />}
      {/* Stale (previous / next is fetching the next item): everything but the bar is inert, so the arrows keep working. */}
      {!cz.customising && cz.saved && <SavedStrip text={cz.saved.text} onUndo={cz.undoSaved} onDismiss={cz.dismissSaved} />}
      {cz.customising && data.customise && (
        <CustomiseBar boardName={board.name} instant={data.customise.instant} dirty={cz.dirty} saving={cz.saving} canReset={cz.layout !== null}
          onSave={() => void cz.save()} onCancel={cz.cancel} onReset={cz.reset} />
      )}
      <div className="sx-rec-titlerow" inert={stale || cz.customising || undefined}>{title}</div>
      {cz.customising ? (
        <HeaderEditor card={card} fields={defs} draft={cz.draft} setDraft={cz.setDraft} renderFact={factOf} narrow={!wide} />
      ) : (card.header.length > 0 || slots?.sla || data.client) && (
        <div className="sx-rec-facts" inert={stale || undefined}>
          {card.header.map((f) => <Fragment key={f.id}>{factOf(f)}</Fragment>)}
          {data.client && clientFact(data.client)}
          {slots?.sla}
        </div>
      )}
      {row.archivedAt && (
        <div className="sx-rec-banner sx-rec-archived" role="status">
          <Archive {...ICON} aria-hidden />
          <span className="fx-chip fx-chip-warn">Archived</span>
          <span>It&apos;s out of every view.</span>
          <span className="wl-spacer" />
          {data.canArchive && <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => void archive(false)}>Restore</button>}
        </div>
      )}
      {slots?.approvals}
    </header>
  );

  const fieldRow = (f: FieldDef) => {
    const isStatus = f.type === "status";
    const editable = canEdit && isInlineEditable(f);
    const open = editing === f.key && editable;
    const { value, link } = display(f);
    return (
      <div key={f.id} className="sx-prop" data-type={f.type} data-editable={editable || undefined} data-open={open || undefined} data-flash={flashOf(f.key)}
        onClick={(e) => { if (editable && !open && f.type !== "checkbox" && !(e.target as HTMLElement).closest("button, a, input, textarea, [role=listbox]")) setEditing(f.key); }}>
        <dt id={`wl-f-${f.key}`}><FieldIcon type={f.type} />{f.name}{f.required ? " *" : ""}{f.readOnly && <ReadOnlyMark />}</dt>
        <dd ref={(el) => { anchors.current[f.key] = el; }}>
          {open && !floats(f) ? editor(f) : editable ? (
            f.type === "checkbox" ? <label className="sx-prop-check">{editor(f)}</label> : (
              <button type="button" className="wl-kv-value" aria-labelledby={`wl-f-${f.key}`} aria-describedby={`wl-v-${f.key}`} aria-expanded={floats(f) ? open : undefined} onClick={() => setEditing(f.key)}>
                <span id={`wl-v-${f.key}`} className="sx-prop-value">{value}</span>
                <Pencil className="sx-prop-pen" size={14} strokeWidth={1.75} aria-hidden />
              </button>
            )
          ) : (
            <span className="wl-kv-value" style={{ cursor: "default" }}><span className="sx-prop-value">{value}</span></span>
          )}
          {!open && link}
          {open && !floats(f) && refusal(f.key)}
          {f.type === "ai" && <AiValueMeta detail={data.ai?.find((d) => d.field === f.key)} recordId={row.id} canRecompute={canEdit} onDone={onReread} />}
          {open && floats(f) && floating(f, isStatus ? (v) => void (typeof v === "string" ? move(f, v) : endEdit()) : undefined)}
        </dd>
      </div>
    );
  };

  const linkPicker = (f: FieldDef) => (
    <FloatingEditor anchorRef={{ current: anchors.current[f.key] ?? null }} label={`Edit ${f.name}`} onCancel={endEdit}>
      <LinkPicker field={f} recordId={row.id} cell={linkCells[f.key]} api={LINK_API} onOpen={onOpenRecord} onClose={endEdit}
        onRow={(r) => {
          if (isLinkCell(r.values[f.key])) setLinkCells((c) => ({ ...c, [f.key]: r.values[f.key] as LinkCell }));
          setRow((prev) => (r.version > prev.version ? { ...prev, version: r.version, updatedAt: r.updatedAt } : prev));
          onChange?.(r);
        }} />
    </FloatingEditor>
  );

  const linkRow = (f: FieldDef) => {
    const chips = linkCells[f.key]?.items ?? [];
    const editable = canEdit && !f.readOnly && !f.conversionId;
    const open = editing === f.key && editable;
    return (
      <div key={f.id} className="sx-prop" data-type={f.type} data-editable={editable || undefined} data-open={open || undefined} data-flash={flashOf(f.key)}
        onClick={(e) => { if (editable && !open && !(e.target as HTMLElement).closest("button, a")) setEditing(f.key); }}>
        <dt id={`wl-f-${f.key}`}><FieldIcon type={f.type} />{f.name}{f.readOnly && <ReadOnlyMark />}</dt>
        <dd ref={(el) => { anchors.current[f.key] = el; }}>
          <div className="sx-prop-links">
            {chips.length ? (
              <ul className="sx-rec-links">
                {chips.map((l) => (
                  <li key={l.id}><Link className="sx-rec-link" href={`/records/${l.id}`} onClick={openRelated(l.id)} title={`${l.boardName ? l.boardName + " · " : ""}${l.displayId} ${l.title}`}>
                    {l.colour && <ColourDot colour={l.colour} />}<span className="wl-cell-id">{l.boardName && `${l.boardName} · `}{l.displayId}</span> {l.title}
                  </Link></li>
                ))}
                {(linkCells[f.key]?.total ?? 0) > chips.length && <li className="sx-rec-link-more">+{linkCells[f.key]!.total - chips.length}</li>}
              </ul>
            ) : <span className="sx-prop-value"><FieldValue field={f} value={null} defs={defs} people={people} teams={teams} /></span>}
            {editable && (
              <button type="button" className="sx-link-edit" aria-labelledby={`wl-f-${f.key}`} aria-expanded={open} title={`Change ${f.name.toLowerCase()}`}
                onClick={() => setEditing(open ? null : f.key)}><Plus size={14} strokeWidth={2} aria-hidden /></button>
            )}
          </div>
          {open && linkPicker(f)}
        </dd>
      </div>
    );
  };

  const hasSubItems = data.children.length > 0 || (!!api.createRecord && data.subBoards.length > 0);
  const blockOf = (key: CardBlock): ReactNode => (key === "@subitems"
    ? hasSubItems && (
      <SubItems record={row} initial={data.children} subBoards={data.subBoards} canEdit={canEdit} api={api} people={people} teams={teams}
        onOpenRecord={onOpenRecord} onAdded={(r) => onChange?.(r)} />
    )
    : slots?.time && <Slot title="Time" lane="lane TT"><h3 className="sx-rec-h">Time</h3>{slots.time}</Slot>);
  const itemsOf = (items: readonly CardItem[]): ReactNode[] => {
    const out: ReactNode[] = [];
    let run: FieldDef[] = [];
    const flush = () => {
      if (run.length) out.push(<dl key={`dl-${run[0]!.key}`} className="wl-kv sx-props">{run.map((f) => (isLinkField(f) ? linkRow(f) : fieldRow(f)))}</dl>);
      run = [];
    };
    for (const it of items) {
      if (it.kind === "field") { run.push(it.field); continue; }
      flush();
      const b = blockOf(it.key);
      if (b) out.push(<Fragment key={it.key}>{b}</Fragment>);
    }
    flush();
    return out;
  };
  const section = (sec: ResolvedSection, i: number) => {
    const body = itemsOf(sec.items);
    if (!sec.name) return (
      <section key={`s${i}`} className="sx-rec-section" aria-label="Fields">
        {i === 0 && !sec.items.some((it) => it.kind === "field") && <p className="wl-muted sx-rec-none">No other fields on this board.</p>}
        {body}
      </section>
    );
    if (!body.length) return null; // a named section with nothing to show on this item
    const shut = folded.has(sec.name);
    const id = `sx-sec-${row.id}-${i}`;
    return (
      <section key={`s${i}`} className="sx-rec-section" aria-label={sec.name} data-folded={shut || undefined}>
        <h3 className="sx-rec-h">
          {sec.name}
          <button type="button" className="sx-icon-btn-xs sx-rec-fold" aria-expanded={!shut} aria-controls={id} aria-label={sec.name}
            title={shut ? "Show this section" : "Fold this section"} onClick={() => toggleFold(sec.name!)}><ChevronDown {...ICON_SM} aria-hidden /></button>
        </h3>
        <div id={id} className="sx-rec-section-body" hidden={shut}>{body}</div>
      </section>
    );
  };
  const hiddenCount = card.hidden.length;
  const notes: Partial<Record<CardBlock, string>> = {
    ...(hasSubItems ? {} : { "@subitems": "Shows when the item can have sub-items" }),
    ...(slots?.time ? {} : { "@time": "Shows when the board has a time tracking column" }),
  };

  const details = cz.customising ? (
    <BodyEditor card={card} fields={defs} draft={cz.draft} setDraft={cz.setDraft} notes={notes} recordId={row.id} narrow={!wide} />
  ) : (
    <>
      {card.sections.map(section)}
      {hiddenCount > 0 && (
        <div className="sx-rec-hidden">
          <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" aria-expanded={showHidden} aria-controls={`sx-hid-${row.id}`} onClick={() => setShowHidden((v) => !v)}>
            <ChevronDown {...ICON_SM} aria-hidden className="sx-rec-hidden-chev" />
            {showHidden ? "Hide" : "Show"} {hiddenCount} hidden {hiddenCount === 1 ? "field" : "fields"}
          </button>
          {showHidden && <section id={`sx-hid-${row.id}`} className="sx-rec-section" aria-label="Hidden fields">{itemsOf(card.hidden)}</section>}
        </div>
      )}
      <footer className="sx-rec-stamp">
        <span title={formatDateTime(row.createdAt)} suppressHydrationWarning>Created {formatRelativeTime(row.createdAt, { dateAfterDays: 7 })}</span>
        <span aria-hidden>·</span>
        <span title={formatDateTime(row.updatedAt)} suppressHydrationWarning>updated {formatRelativeTime(row.updatedAt, { dateAfterDays: 7 })}</span>
        <span aria-hidden>·</span>
        <span>version {row.version}</span>
      </footer>
    </>
  );

  // A tab held from another card that this one hides opens the first.
  const tabs: Tab[] = wide ? card.tabs : [card.tabs[0]!, "info", ...card.tabs.slice(1)];
  const pick = (t: Tab | null | undefined) => (t && tabs.includes(t) ? t : null);
  const tab: Tab = pick(heldTab) ?? pick(ownTab) ?? tabs[0]!;
  const count = (t: Tab) => (t === "updates" ? slots?.counts?.updates : t === "files" ? slots?.counts?.files : undefined);
  const idFor = (t: Tab, part: "tab" | "panel") => `sx-rec-${part}-${row.id}-${t}`;
  function onTabKey(e: KeyboardEvent<HTMLButtonElement>) {
    const i = tabs.indexOf(tab);
    const next = e.key === "ArrowRight" ? tabs[(i + 1) % tabs.length] : e.key === "ArrowLeft" ? tabs[(i - 1 + tabs.length) % tabs.length]
      : e.key === "Home" ? tabs[0] : e.key === "End" ? tabs[tabs.length - 1] : null;
    if (!next) return;
    e.preventDefault();
    setTab(next);
    document.getElementById(idFor(next, "tab"))?.focus();
  }
  const panelBody = (t: CardTab): ReactNode => (t === "updates" ? (<>
    {slots?.heldEmails}
    <Slot title="Updates" lane="lane C">{slots?.comments}</Slot>
  </>) : t === "files" ? (<>
    <Slot title="Files" lane="lane C">{slots?.files}</Slot>
    {slots?.documents && <Slot title="Documents" lane="lane DOC"><h3 className="sx-rec-h">Documents</h3>{slots.documents}</Slot>}
    {slots?.signatures}
    {slots?.pages}
  </>) : <Slot title="Activity" lane="lane C">{slots?.activity}</Slot>);
  const panel = (t: Tab, body: ReactNode) => (
    <div key={t} role="tabpanel" id={idFor(t, "panel")} aria-labelledby={idFor(t, "tab")} className="sx-rec-panel" data-tab={t} hidden={tab !== t}>{body}</div>
  );

  return (
    // The drawer focuses the card itself on opening (data-autofocus), not its first button.
    <article ref={shell} className="wl-record sx-rec" data-layout={wide ? "split" : "tabs"} aria-label={`${row.displayId} ${row.title}`} tabIndex={-1} data-autofocus=""
      data-stale={stale || undefined} aria-busy={stale || undefined} data-customising={cz.customising || undefined}
      onKeyDown={(e) => {
        // Escape while customising leaves customising (nothing saved), not the card.
        if (cz.customising && e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); cz.cancel(); }
      }}>
      {head}
      <div className="sx-rec-body" inert={stale || undefined}>
        {wide && <div className="sx-rec-info" role="region" aria-label="Details">{details}</div>}
        <div className="sx-rec-side">
          {cz.customising ? (<>
            <TabsEditor card={card} fields={defs} draft={cz.draft} setDraft={cz.setDraft} narrow={!wide} />
            {wide
              ? <div className="sx-rec-panel sx-cz-preview" inert aria-hidden>{panelBody(card.tabs[0]!)}</div>
              : <div className="sx-rec-info">{details}</div>}
          </>) : (<>
            <div className="sx-tabs" role="tablist" aria-label="Item sections">
              {tabs.map((t) => (
                <button key={t} type="button" role="tab" id={idFor(t, "tab")} aria-selected={tab === t} aria-controls={idFor(t, "panel")} tabIndex={tab === t ? 0 : -1}
                  className="sx-tab" onClick={() => setTab(t)} onKeyDown={onTabKey}>
                  {TAB_LABEL[t]}{count(t) ? <span className="sx-rec-tab-count">{count(t)}</span> : null}
                </button>
              ))}
            </div>
            {wide && data.customise && (
              <Tooltip content="Customise card">
                <button type="button" className="sx-icon-btn sx-cz-open" aria-label="Customise card" disabled={stale} onClick={cz.start}><SlidersHorizontal {...ICON} aria-hidden /></button>
              </Tooltip>
            )}
            {card.tabs.map((t) => panel(t, panelBody(t)))}
            {!wide && panel("info", <div className="sx-rec-info">{details}</div>)}
          </>)}
        </div>
      </div>
      {moving && <MoveToBoard board={board} record={row} onClose={() => setMoving(false)} />}
      {repeating && <Repeat recordId={row.id} onClose={() => setRepeating(false)} />}
    </article>
  );
}

/** An empty title is refused here, and a refusal from the server comes back with what was typed. */
function TitleEditor({ initial, error, onSave, onCancel }: { initial: string; error?: string; onSave: (title: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  const [empty, setEmpty] = useState(false);
  const done = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const clean = (s: string) => s.replace(/\s+/g, " ").trim();
  const message = empty ? "A title can't be empty." : error;
  return (
    <div className="sx-rec-title-edit">
      <textarea ref={box} className="fx-input sx-rec-title-input" aria-label="Title" rows={1} value={text} maxLength={500}
        aria-invalid={!!message || undefined} aria-describedby={message ? "sx-rec-title-error" : undefined}
        onChange={(e) => { setText(e.target.value.replace(/[\r\n]+/g, " ")); setEmpty(false); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            const v = clean(text);
            if (!v) return setEmpty(true);
            done.current = true;
            onSave(v);
          } else if (e.key === "Escape") {
            e.preventDefault(); e.stopPropagation();
            done.current = true;
            onCancel();
          }
        }}
        onBlur={() => {
          if (done.current) return;
          done.current = true;
          const v = clean(text);
          if (v) onSave(v); else onCancel();
        }} />
      {message && <p id="sx-rec-title-error" className="sx-prop-error" role="alert">{message}</p>}
    </div>
  );
}

/** A popover is shown a frame or two after it mounts, so this waits until the box can take the focus. */
function FocusFirst({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0, tries = 0;
    const go = () => {
      const el = box.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input:not([type=hidden]), textarea");
      if (el && el.getClientRects().length) {
        el.focus({ preventScroll: true });
        if (el.selectionStart !== null) el.setSelectionRange(el.value.length, el.value.length);
        return;
      }
      if (tries++ < 20) frame = requestAnimationFrame(go);
    };
    frame = requestAnimationFrame(go);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <div ref={box}>{children}</div>;
}

/** Without a mark, a read-only field reads as one that is simply hard to click. */
function ReadOnlyMark() {
  return (
    <span className="sx-kv-lock" title="You can see this, but a column permission keeps you from changing it">
      <Lock size={12} strokeWidth={2} aria-hidden /><span className="fx-sr-only">, read only</span>
    </span>
  );
}
