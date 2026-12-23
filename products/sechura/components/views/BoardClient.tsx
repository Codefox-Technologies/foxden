"use client";

import { Alert } from "@/packages/brand/react/Notice";
import { NoMatch, type ViewFilter } from "@/components/views/ViewStates";
import { attempt, attempting } from "@/lib/ui/attempt";
import { ChangedField, type EditConflict } from "@/components/live/Presence";

import { useCallback, useEffect, useMemo, useOptimistic, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { Id, RecordRow } from "@/lib/core/types";
import { FORM_FIELD_TYPES, type FormSettings, type ViewDefinition } from "@/lib/core/views/types";
import type { SettingsOutcome } from "./ViewSettings";
import type { BoardPageData } from "@/lib/ui/board-data";
import type { RecordCardData } from "@/lib/ui/record-card";
import { answered, inTurn, patchRow, settle } from "@/lib/ui/optimistic";
import { definitionFrom, encodeViewState, isDirty, pinnedParams, type ViewState } from "@/lib/ui/view-state";
import { toast } from "@/packages/brand/react/Toaster";
import { PartBoundary } from "@/components/ui/LoadFailed";
import { EmptyState } from "@/packages/brand/react/feedback";
import { asStrings, usePreference } from "@/components/shell/preferences";
import { prefKey } from "@/lib/core/preferences/keys";
import { Plus } from "lucide-react";
import type { Section } from "@/lib/ui/sections";
import { operandKey } from "@/lib/ui/view-state";
import {
  addAbsenceAction, createRecordAction as createRecordRaw, deleteAbsenceAction, loadCalendarAction, loadChildrenAction, loadColumnAction, loadLiveRowsAction, loadLiveRowsByIdAction, loadRecordCardAction, loadRowsAction,
  loadSectionRowsAction, loadSectionTailsAction, loadChildCountsAction,
  moveJobAction as moveJobRaw, moveStageAction as moveStageRaw, placeRecordAction as placeRecordRaw, publishFormAction, saveCapacityAction, saveCellAction as saveCellRaw,
  saveViewAction as saveViewRaw, setArchivedAction as setArchivedRaw, setDatesAction as setDatesRaw,
  setDependencyAction, setFormEmbedAction, submitFormAction, unpublishFormAction, loadTimelineAction, searchLinkTargetsAction, linkListAction, editLinkAction,
} from "@/app/(work)/actions";
import { keepLinkCells } from "@/lib/ui/link-chips";
import type { Place } from "@/lib/core/records/rank";
import { placeIn } from "@/lib/ui/manual-order";
import type { LinkApi } from "@/components/fields/LinkPicker";
import type { DrawerPaging } from "@/components/record/RecordDrawer";
import type { KanbanNav } from "./kanban/KanbanView";
import { useLive, type LiveChange } from "@/lib/ui/live";
import { groupAt, keepLoaded, withTail, liveTargets, viewReadsCalculated } from "@/lib/ui/board-live";
import { TableView } from "./table/TableView";
import dynamic from "next/dynamic";
import { ViewBar } from "./ViewBar";
import { ImportButton, useExport } from "./BoardIO";
import { BoardHeader } from "./BoardHeader";
import { useProject } from "./ProjectHead";
import type { BoardProject } from "@/lib/core/projects/projects";
import { NewGroupComposer, NewItemButton, NewItemComposer } from "./NewItem";
import { groupLabel } from "./table/TableView";
import type { RecordCardApi } from "@/components/record/RecordCard";
import type { NewView } from "./NewViewDialog";
import { ConfigureProvider } from "./configure/useConfigure";
import { useTableConfig } from "./configure/BoardConfig";
import { LabelsProvider } from "./configure/LabelEditor";
const ColourRules = dynamic(() => import("./configure/ColourRules").then((m) => m.ColourRules), { ssr: false });
import { loadGalleryPageAction, loadLaneAction, loadLaneCellAction, moveCardAction as moveCardRaw } from "@/app/(work)/gallery-actions";
import { duplicateItemAction as duplicateItemRaw } from "@/app/(work)/table-actions";
import { tracked } from "@/lib/ui/in-flight";
import { rememberViewport, tableRectFor } from "@/lib/ui/viewport";
import { useViewTop } from "./view-top";
import { useRowSelection } from "./table/selection";
import { isAttrColumn } from "./table/columns";
import type { CellsRequest } from "./table/TableView";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { pausesLink, sentForApproval, useConfigure } from "./configure/useConfigure";
const BatchBar = dynamic(() => import("./table/BatchBar").then((m) => m.BatchBar), { ssr: false });
import type { CardLook } from "./gallery/CardSettings";
import { nounsOf } from "@/lib/core/roles";

// Code-split: the table view's first paint doesn't wait for the drag library or the card.
const KanbanView = dynamic(() => import("./kanban/KanbanView").then((m) => m.KanbanView));
const WorkloadView = dynamic(() => import("./workload/WorkloadView").then((m) => m.WorkloadView));
const DispatchView = dynamic(() => import("./dispatch/DispatchView").then((m) => m.DispatchView));
// Server-rendered, so each view starts loading its engine as its chunk evaluates, before the page hydrates.
// The engines mount in effects.
const CalendarView = dynamic(() => import("./calendar/CalendarView").then((m) => m.CalendarView));
const TimelineView = dynamic(() => import("./timeline/TimelineView").then((m) => m.TimelineView));
const ChartView = dynamic(() => import("./chart/ChartView").then((m) => m.ChartView));
const FormPanel = dynamic(() => import("./form/FormPanel").then((m) => m.FormPanel));
const GalleryView = dynamic(() => import("./gallery/GalleryView").then((m) => m.GalleryView));
const Swimlanes = dynamic(() => import("./kanban/Swimlanes").then((m) => m.Swimlanes));
const CardSettings = dynamic(() => import("./gallery/CardSettings").then((m) => m.CardSettings));
const NewViewDialog = dynamic(() => import("./NewViewDialog").then((m) => m.NewViewDialog), { ssr: false });
const ViewSettings = dynamic(() => import("./ViewSettings").then((m) => m.ViewSettings), { ssr: false });
const RecordDrawer = dynamic(() => import("@/components/record/RecordDrawer").then((m) => m.RecordDrawer), { ssr: false });
// Loads when opened: the board's first paint is budgeted.
const ColumnsDrawer = dynamic(() => import("./configure/ColumnsDrawer").then((m) => m.ColumnsDrawer), { ssr: false });

const sectionKey = (s: Section) => s.key;

/** One "created" toast that each new item rewrites, so typing ten items shows one toast, not a stack. */
const CREATED_TOAST = "sx-record-created";

// Each answers a dropped request as a refusal (lib/ui/attempt.ts), and holds the page while it is out, so a
// reload asks first (lib/ui/in-flight.ts).
const saveCellAction = inTurn(tracked(attempting(saveCellRaw))), createRecordAction = tracked(attempting(createRecordRaw)), placeRecordAction = inTurn(tracked(attempting(placeRecordRaw)));
const moveJobAction = inTurn(tracked(attempting(moveJobRaw))), moveStageAction = inTurn(tracked(attempting(moveStageRaw))), moveCardAction = inTurn(tracked(attempting(moveCardRaw)));
const setArchivedAction = tracked(attempting(setArchivedRaw)), setDatesAction = inTurn(tracked(attempting(setDatesRaw))), duplicateItemAction = tracked(attempting(duplicateItemRaw));
// The table's own two say in their words that the connection dropped.
const saveCellOrThrow = inTurn(tracked(saveCellRaw)), placeRecordOrThrow = inTurn(tracked(placeRecordRaw));
// A view's save holds the page too: a reload straight after one showed the old words.
const ShareDialog = dynamic(() => import("./ShareDialog").then((m) => m.ShareDialog), { ssr: false });
const saveViewAction = tracked(attempting(saveViewRaw));

const api: RecordCardApi = { saveCell: saveCellAction, moveStage: moveStageAction, setArchived: setArchivedAction, createRecord: createRecordAction, duplicate: duplicateItemAction as RecordCardApi["duplicate"] };
const workloadApi = { saveCapacity: attempting(saveCapacityAction), addAbsence: attempting(addAbsenceAction), deleteAbsence: attempting(deleteAbsenceAction) };
const linkApi: LinkApi = { search: attempting(searchLinkTargetsAction), list: attempting(linkListAction), edit: tracked(attempting(editLinkAction)) };
const loadChildren = attempting(loadChildrenAction), setDependency = attempting(setDependencyAction);

export function BoardClient(props: { data: BoardPageData; project: BoardProject; initialRecord: Id | null; initialCard: RecordCardData | null; initialPanel?: "columns" | null;
  /** The window's width as the request knew it (lib/ui/viewport.ts), or null. */
  viewport?: number | null }) {
  return (
    <ConfigureProvider board={props.data.board.key} instant={props.data.config.instant} canPropose={props.data.config.canPropose} ownerName={props.data.config.ownerName}
      linked={props.data.publicLink === "live" ? props.data.view.name : undefined}>
      <Board {...props} />
    </ConfigureProvider>
  );
}

function Board({ data, project: read, initialRecord, initialCard, initialPanel = null, viewport = null }: { data: BoardPageData; project: BoardProject; initialRecord: Id | null; initialCard: RecordCardData | null; initialPanel?: "columns" | null; viewport?: number | null }) {
  const router = useRouter();
  const pageRef = useRef<HTMLDivElement>(null);
  useViewTop(pageRef);
  const [tableRect] = useState(() => tableRectFor(viewport));
  useEffect(() => {
    rememberViewport();
    let t: ReturnType<typeof setTimeout> | null = null;
    const later = () => { if (t) clearTimeout(t); t = setTimeout(rememberViewport, 500); };
    window.addEventListener("resize", later);
    return () => { window.removeEventListener("resize", later); if (t) clearTimeout(t); };
  }, []);
  const pathname = usePathname();
  const { board, defs, view } = data;
  const project = useProject(board, read);
  const [pending, startTransition] = useTransition();

  const [rows, setRows] = useState<RecordRow[]>(data.table?.rows ?? []);
  const [cursor, setCursor] = useState<string | null>(data.table?.nextCursor ?? null);
  const [total, setTotal] = useState(data.table?.total ?? 0);
  const [sections, setSections] = useState<Section[] | null>(data.table?.sections ?? null);
  const [childCounts, setChildCounts] = useState<Record<Id, number>>(data.table?.childCounts ?? {});
  /** The groups as they stand, and the view (its filter, sort and grouping) they were read for. */
  const sectionsNow = useRef(sections);
  sectionsNow.current = sections;
  const shownFor = useRef("");
  useEffect(() => {
    const again = JSON.stringify(pinnedParams(data.state, data.view.definition, { view: data.view.key }));
    // The page opened with these rows. Setting them again as it arrived left an update waiting while a refresh was on its
    // way, and every draw until then made a new list: whatever followed the rows drew without end.
    if (!shownFor.current) return void (shownFor.current = again);
    const same = shownFor.current === again;
    shownFor.current = again;
    // The same list or groups read again (a change to the board, this person's own edit too): what was loaded stays.
    const list = { rows: data.table?.rows ?? [], nextCursor: data.table?.nextCursor ?? null };
    const whole = same && data.table && !data.table.sections ? keepLoaded([list], [latest.current], () => null) : { groups: [list], tails: [] };
    setRows(whole.groups[0]!.rows);
    setCursor(whole.groups[0]!.nextCursor);
    setTotal(data.table?.total ?? 0);
    setChildCounts((c) => (whole.tails.length ? { ...c, ...data.table?.childCounts } : data.table?.childCounts ?? {}));
    const kept = data.table?.sections && same ? keepLoaded(data.table.sections, sectionsNow.current ?? [], sectionKey) : null;
    setSections(kept?.groups ?? data.table?.sections ?? null);
    let live = true;
    const tail = whole.tails[0];
    if (tail) void (async () => {
      const page: { rows: RecordRow[]; nextCursor: string | null } = { rows: [], nextCursor: tail.cursor };
      while (page.nextCursor && page.rows.length < tail.want) {
        const res = await attempt(loadRowsAction(data.board.key, Object.fromEntries(new URLSearchParams(encodeViewState(data.state, data.view.definition, { view: data.view.key }))), page.nextCursor, Math.min(tail.want - page.rows.length, 2_000)));
        if (!live) return;
        if (!res.ok || !res.data) return setBoardChanged(true); // not read: the notice offers them instead
        page.rows.push(...res.data.rows);
        page.nextCursor = res.data.nextCursor;
      }
      const next = withTail(latest.current, list, whole.groups[0], page);
      if (next === latest.current) return;
      setRows(next.rows);
      setCursor(next.nextCursor);
    })();
    if (!kept?.tails.length) return () => { live = false; };
    void attempt(loadSectionTailsAction(data.board.key, Object.fromEntries(new URLSearchParams(encodeViewState(data.state, data.view.definition, { view: data.view.key }))), kept.tails)).then((res) => {
      if (!live) return;
      if (!res.ok || !res.data) return setBoardChanged(true); // not read: the notice offers them instead
      setSections((ss) => ss && ss.map((s) => {
        const at = kept.tails.findIndex((t) => JSON.stringify(t.key) === JSON.stringify(s.key ?? null));
        return at < 0 ? s : withTail(s, groupAt(data.table!.sections!, sectionKey, s.key), groupAt(kept.groups, sectionKey, s.key), res.data![at]!);
      }));
      setChildCounts((c) => Object.assign({ ...c }, ...res.data!.map((p) => p.childCounts)));
    });
    return () => { live = false; };
  }, [data]);
  /** A row a write hands back keeps the link cells on screen. */
  const mapRows = useCallback((fn: (r: RecordRow) => RecordRow | null) => {
    const apply = (rs: RecordRow[]) => rs.flatMap((r) => { const x = fn(r); return x ? [keepLinkCells(r, x)] : []; });
    setRows(apply);
    setSections((ss) => ss && ss.map((s) => {
      const next = apply(s.rows);
      return next.length === s.rows.length && next.every((r, i) => r === s.rows[i]) ? s : { ...s, rows: next, count: s.count - (s.rows.length - next.length) };
    }));
  }, []);

  const query = useCallback((state: ViewState, extra: Record<string, string> = {}) =>
    encodeViewState(state, view.definition, { view: view.key, ...extra }), [view]);
  const params = useMemo(() => Object.fromEntries(new URLSearchParams(query(data.state))), [query, data.state]);
  // A write on all of the view (a batch, a group's paste or copy) carries the state as shown, every part spelled
  // out.
  const writeParams = useMemo(() => pinnedParams(data.state, view.definition, { view: view.key }), [data.state, view]);

  /** What the page was read for: a re-read of the same keeps the cards a person had loaded past the first page. */
  const queryKey = useMemo(() => JSON.stringify(writeParams), [writeParams]);

  // A workload or dispatch board keeps its time window across filter changes.
  const windowParams: Record<string, string> = data.workload ? { period: data.workload.period, from: data.workload.from }
    : data.dispatch ? { date: data.dispatch.anchor, ...(data.dispatch.timed ? { span: data.dispatch.mode === "hours" ? "day" : "week" } : {}) } : {};
  // The toolbar shows a change while the board is read for it, so the next one builds on it and typing in the search
  // box isn't put back to the words last sent.
  const [asked, setAsked] = useOptimistic(data.state);
  /** What a new item takes its values from: the filter as the toolbar shows it, even while the board is still read for it. */
  const newParams = useMemo(() => pinnedParams(asked, view.definition, { view: view.key }), [asked, view]);
  const navigate = (state: ViewState) => startTransition(() => { setAsked(state); router.replace(`${pathname}?${query(state, windowParams)}`, { scroll: false }); });
  const setWindow = (extra: Record<string, string>) => startTransition(() => router.replace(`${pathname}?${query(data.state, extra)}`, { scroll: false }));
  /** The address the board was last read at. A card (or the Columns panel) changes the address without telling Next, and its next
   *  refresh then sent the window to the top: on a phone, where the list scrolls with the page, that lost your place. */
  const readAt = useRef("");
  useEffect(() => { readAt.current = window.location.href; }, []);
  const refresh = useCallback(() => startTransition(() => {
    const at = window.location.href;
    if (at !== readAt.current) router.replace(at, { scroll: false });
    readAt.current = at;
    router.refresh();
  }), [router]);
  const [saving, setSaving] = useState(false);
  /** Saving over a view whose public link works stops that link: asked first. */
  const maySave = async () => data.publicLink !== "live" || (await confirm(pausesLink(view.name)));
  async function saveView() {
    if (!(await maySave())) return;
    setSaving(true);
    const res = await saveViewAction({ board: board.key, key: view.key, name: view.name, kind: view.kind, definition: definitionFrom(data.state, view.definition), personal: view.personal });
    setSaving(false);
    if (!res.ok) return void toast(res.error ?? "The view wasn't saved.", { tone: "danger" });
    if (!res.data && res.details?.proposalId) return void toast(sentForApproval(res.details.needs), { tone: "success" });
    toast(`Saved "${view.name}".`, { tone: "success" });
    startTransition(() => router.replace(`${pathname}?view=${view.key}${data.state.search ? `&q=${encodeURIComponent(data.state.search)}` : ""}`, { scroll: false }));
  }

  async function saveLook(look: CardLook) {
    if (!(await maySave())) return;
    const definition = { ...view.definition };
    if (view.kind === "gallery") definition.gallery = { coverField: look.coverField, fit: look.fit, size: look.size ?? "m" };
    else if (definition.kanban) {
      const { statusField, hidden } = definition.kanban;
      definition.kanban = { statusField, ...(hidden ? { hidden } : {}), ...(look.coverField ? { coverField: look.coverField, fit: look.fit } : {}) };
    }
    setSaving(true);
    const res = await saveViewAction({ board: board.key, key: view.key, name: view.name, kind: view.kind, definition, personal: view.personal });
    setSaving(false);
    if (!res.ok) return void toast(res.error ?? "The view wasn't saved.", { tone: "danger" });
    if (!res.data && res.details?.proposalId) return void toast(sentForApproval(res.details.needs), { tone: "success" });
    refresh();
  }
  /** Null when applied, the reason when refused, false when it went to the owner for approval. */
  // Edits made one after another build on the last one saved, not on the page's older read.
  const savedForm = useRef<{ base: ViewDefinition; form: FormSettings } | null>(null);
  async function saveForm(patch: Partial<FormSettings>): Promise<string | null | false> {
    const definition = definitionFrom(data.state, view.definition);
    if (!definition.form) return "This view isn't a form.";
    const latest = savedForm.current?.base === view.definition ? savedForm.current.form : definition.form;
    definition.form = { ...latest, ...patch };
    const res = await saveViewAction({ board: board.key, key: view.key, name: view.name, kind: view.kind, definition, personal: view.personal });
    if (!res.ok) return res.error ?? "The form wasn't saved.";
    if (res.data?.definition.form) savedForm.current = { base: view.definition, form: res.data.definition.form };
    if (!res.data && res.details?.proposalId) {
      toast(sentForApproval(res.details.needs), { tone: "success" });
      return false;
    }
    refresh();
    return null;
  }
  const canSave = view.personal ? data.canKeepPersonal : data.canSaveView && (!view.locked || data.canLockViews);
  // Saves the SAVED view with the changed setting: an unsaved filter on screen stays unsaved.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  async function saveSettings(definition: ViewDefinition): Promise<SettingsOutcome> {
    if (!(await maySave())) return { status: "refused", error: "Nothing was changed." };
    const res = await saveViewAction({ board: board.key, key: view.key, name: view.name, kind: view.kind, definition, personal: view.personal });
    if (!res.ok) return { status: "refused", error: res.error ?? "The view wasn't saved." };
    if (!res.data && res.details?.proposalId) {
      toast(sentForApproval(res.details.needs), { tone: "success" });
      return { status: "proposed" };
    }
    refresh();
    return { status: "applied", definition: res.data!.definition };
  }
  const kanbanHiding = (() => {
    const k = view.definition.kanban;
    const status = k && defs.fields.find((f) => f.key === k.statusField);
    if (!k || !status) return {};
    const hidden = (defs.stages.get(status.id) ?? []).filter((st) => !st.archivedAt && k.hidden?.includes(st.key)).map((st) => ({ key: st.key, label: st.label }));
    return {
      hiddenStages: hidden, onShowHidden: canSave ? () => setSettingsOpen(true) : undefined,
      onHideStage: canSave ? (key: string) => void saveSettings({ ...view.definition, kanban: { ...k, hidden: [...(k.hidden ?? []), key] } }) : undefined,
    };
  })();
  // A kanban offers card settings only when there's a files field to take a cover from.
  const hasFiles = defs.fields.some((f) => f.type === "file" && !f.archivedAt);

  const loading = useRef(false);
  const loadMore = useCallback(async (): Promise<RecordRow[]> => {
    if (!cursor || loading.current) return [];
    loading.current = true;
    const res = await attempt(loadRowsAction(board.key, params, cursor));
    loading.current = false;
    if (!res.ok || !res.data) { toast(res.error ?? "Couldn't load more records.", { tone: "danger" }); return []; }
    const seen = new Set(rows.map((r) => r.id));
    const added = res.data.rows.filter((r) => !seen.has(r.id));
    setRows((rs) => { const had = new Set(rs.map((r) => r.id)); return [...rs, ...res.data!.rows.filter((r) => !had.has(r.id))]; });
    setCursor(res.data.nextCursor);
    // Sub-item counts follow the rows rather than holding them up.
    void attempt(loadChildCountsAction(board.key, res.data.rows.map((r) => r.id)))
      .then((c) => { if (c.ok && c.data) setChildCounts((x) => ({ ...x, ...c.data })); });
    return added;
  }, [board.key, params, cursor, rows]);
  const loadColumn = useCallback(async (stageId: Id | null, c: string, want?: number) => {
    const res = await attempt(loadColumnAction(board.key, params, stageId, c, want));
    if (!res.ok || !res.data) { toast(res.error ?? "Couldn't load more records.", { tone: "danger" }); return null; }
    return res.data;
  }, [board.key, params]);

  const replaceRow = useCallback((row: RecordRow) => {
    const known = rows.some((r) => r.id === row.id) || !!sections?.some((s) => s.rows.some((r) => r.id === row.id));
    mapRows((r) => (r.id !== row.id ? r : row.archivedAt ? null : row));
    if (row.archivedAt && known) setTotal((t) => Math.max(0, t - 1));
  }, [rows, sections, mapRows]);

  const groupField = data.state.groupBy && "field" in data.state.groupBy ? data.state.groupBy.field : null;
  // Answers whether the save went through, so the table can mark a cell it couldn't save.
  const [conflict, setConflict] = useState<EditConflict | null>(null);
  const commitCell = useCallback(async (recordId: Id, column: string, value: unknown): Promise<boolean> => {
    const before = rows.find((r) => r.id === recordId) ?? sections?.flatMap((s) => s.rows).find((r) => r.id === recordId);
    if (!before) return false;
    mapRows((r) => (r.id === recordId ? patchRow(r, column, value) : r));
    let res: Awaited<ReturnType<typeof saveCellAction>>;
    try { res = await saveCellOrThrow({ recordId, expectedVersion: before.version, column, value }); }
    catch {
      mapRows((r) => (r.id === recordId ? answered(r, before, column, {}) : r));
      toast("Not saved: the connection dropped. Press the cell's retry mark to try again.", { tone: "danger" });
      return false;
    }
    const s = settle(before, res);
    mapRows((r) => (r.id === recordId ? answered(r, before, column, res) : r));
    // A change to the grouped field moves the record to another section: re-read the sections.
    if (sections && column === groupField && s.row !== before) refresh();
    if (res.code === "version_conflict" && res.current) {
      setConflict({ row: res.current, column, value });
      return true;
    }
    if (s.toast) toast(s.toast.message, s.retry
      ? { tone: "info", action: { label: "Apply mine again", onClick: () => void commitAgain(s.row, column, value) } }
      : { tone: s.toast.tone });
    return !!(res.ok && res.data);
  }, [rows, sections, groupField, mapRows]); // eslint-disable-line react-hooks/exhaustive-deps
  async function commitAgain(current: RecordRow, column: string, value: unknown) {
    const res = await saveCellAction({ recordId: current.id, expectedVersion: current.version, column, value });
    const s = settle(current, res);
    replaceRow(s.row);
    if (s.toast) toast(s.toast.message, { tone: s.toast.tone });
  }

  /**
   * `key` set: into that group, its field changed in the same command. `false` slides the row back. Grouped, the
   * sections re-read; ungrouped, the list takes the place itself, because a re-read would throw away the pages
   * loaded.
   */
  const placeRow = useCallback(async (recordId: Id, place: Place, key?: unknown): Promise<boolean> => {
    const before = rows.find((r) => r.id === recordId) ?? sections?.flatMap((s) => s.rows).find((r) => r.id === recordId);
    if (!before) return false;
    const set = key !== undefined && groupField ? { column: groupField, value: key } : undefined;
    let res: Awaited<ReturnType<typeof placeRecordAction>>;
    try { res = await placeRecordOrThrow({ board: board.key, params, recordId, place, ...(set ? { set, expectedVersion: before.version } : {}) }); }
    catch { toast("Not moved: the connection dropped. Try again.", { tone: "danger" }); return false; }
    if (!res.ok || !res.data) {
      if (res.current) replaceRow(res.current);
      toast(res.error ?? "Not moved. Try again.", { tone: res.code === "version_conflict" ? "info" : "danger" });
      return false;
    }
    const row = res.data;
    if (sections) refresh();
    // Sent to the bottom of a list still paging: it is past the rows loaded, until they're paged to.
    else setRows((rs) => ("to" in place && place.to === "bottom" && cursor ? rs.filter((r) => r.id !== row.id)
      : placeIn(rs, keepLinkCells(rs.find((r) => r.id === row.id) ?? row, row), place)));
    return true;
  }, [rows, sections, groupField, board.key, params, cursor, replaceRow, refresh]);

  const [composing, setComposing] = useState<null | "item" | "group">(null);
  const [importing, setImporting] = useState(false);
  async function add(t: string): Promise<boolean> {
    const first = view.kind === "table" && sections?.length ? sections[0]! : null;
    if (first) return addInSection(first.key, t, "top");
    const res = await createRecordAction({ board: board.key, params: newParams, title: t, place: "top" });
    if (!res.ok || !res.data) { toast(res.error ?? "The record wasn't created.", { tone: "danger" }); return false; }
    if (view.kind === "table") { setRows((rs) => [res.data!, ...rs]); setTotal((n) => n + 1); }
    else {
      toast(`${res.data.displayId} created.`, { tone: "success", id: CREATED_TOAST, action: { label: "Open", onClick: () => openRecord(res.data!.id) } });
      refresh();
    }
    return true;
  }

  // Changed rows on screen are re-read through the view's own query, so one that no longer matches or can't be
  // read drops out. Anything new re-reads the page, unless the table has paged further: that would throw the
  // loaded rows away, so it waits behind a notice.
  const { listens, ids: shownIds } = liveTargets(view.kind, data, rows, sections);
  const [boardChanged, setBoardChanged] = useState(false);
  useEffect(() => setBoardChanged(false), [data]);
  const liveQueue = useRef(new Map<Id, string>());
  const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ rows, nextCursor: cursor, paged: false, params, grouped: false, sorted: false, more: false });
  latest.current = { rows, nextCursor: cursor, paged: rows.length > (data.table?.rows.length ?? 0), params, grouped: !!sections, sorted: data.state.sort.length > 0, more: !!cursor };
  const flushLive = useCallback(async () => {
    liveTimer.current = null;
    const kinds = new Map(liveQueue.current);
    const ids = [...kinds.keys()];
    liveQueue.current.clear();
    if (view.kind !== "table" || latest.current.grouped || latest.current.sorted || ids.length > 200) return refresh();
    const byId = new Map(latest.current.rows.map((r) => [r.id, r]));
    const known = ids.filter((id) => byId.has(id));
    // Past the first page, a record placed on the board that the table hasn't loaded is read by id and drawn when
    // it stands among the loaded rows. Other changes to records not loaded keep the notice.
    let arriving: Id[] = [];
    if (known.length < ids.length) {
      if (!latest.current.paged) return refresh();
      const unknown = ids.filter((id) => !byId.has(id));
      if (unknown.length <= 200 && unknown.every((id) => kinds.get(id) === "reordered" || kinds.get(id) === "created")) arriving = unknown;
      else setBoardChanged(true);
    }
    if (!known.length && !arriving.length) return;
    const [res, came] = await Promise.all([
      known.length ? attempt(loadLiveRowsAction(board.key, latest.current.params, known.map((id) => byId.get(id)!.number))) : Promise.resolve({ ok: true, data: [] as RecordRow[] }),
      arriving.length ? attempt(loadLiveRowsByIdAction(board.key, latest.current.params, arriving)) : Promise.resolve({ ok: true, data: [] as RecordRow[] }),
    ]);
    if (!res.ok || !res.data) return setBoardChanged(true); // not read: the notice offers them instead
    const fresh = new Map(res.data.map((r) => [r.id, r]));
    const gone = new Set(known.filter((id) => !fresh.has(id)));
    const newcomers = came.ok && came.data ? came.data : [];
    const made = newcomers.filter((r) => kinds.get(r.id) === "created").length;
    const byRank = (a: RecordRow, b: RecordRow) => ((a.rank ?? "") < (b.rank ?? "") ? -1 : (a.rank ?? "") > (b.rank ?? "") ? 1 : a.id < b.id ? -1 : 1);
    setRows((rs) => {
      const next = rs.filter((r) => !gone.has(r.id)).map((r) => {
        const f = fresh.get(r.id);
        return f && f.version >= r.version ? f : r;
      });
      // Without a sort the list is the board's order, so a row someone else moved moves here. The loaded rows end at
      // the last one not moved; a row now past it waits for its page.
      const edge = next.filter((r) => !fresh.has(r.id) || r.rank === byId.get(r.id)?.rank).at(-1)?.rank;
      const within = (r: RecordRow) => !latest.current.more || edge === undefined || (r.rank ?? "") <= edge;
      const have = new Set(next.map((r) => r.id));
      return [...next.filter((r) => !fresh.has(r.id) || within(r)), ...newcomers.filter((r) => !have.has(r.id) && within(r))].sort(byRank);
    });
    if (gone.size || made) setTotal((t) => Math.max(0, t - gone.size + made));
  }, [view.kind, board.key, refresh]);
  useLive({
    onChange: (changes: LiveChange[]) => {
      if (!listens) return;
      const onScreen = new Set(shownIds);
      // A changed update (an edit, a reaction, a pin) leaves every row as it was.
      const mine = changes.filter((c) => c.kind !== "comment_changed" && (c.boardId === board.id || onScreen.has(c.id)));
      // A recalculation on a record off screen re-reads nothing: it can only matter to a view that filters, sorts or
      // groups by a calculated field, which says the board changed instead of reloading under the person.
      const queued = mine.filter((c) => !c.derived || onScreen.has(c.id));
      if (queued.length < mine.length && viewReadsCalculated(defs, data.state, view.definition)) setBoardChanged(true);
      if (!queued.length) return;
      for (const c of queued) liveQueue.current.set(c.id, c.kind);
      liveTimer.current ??= setTimeout(() => void flushLive(), 300);
    },
    onRevoked: (ids) => {
      if (!listens) return;
      if (view.kind !== "table" || latest.current.grouped) return refresh();
      const lost = new Set(ids);
      const n = latest.current.rows.filter((r) => lost.has(r.id)).length;
      if (!n) return;
      setRows((rs) => rs.filter((r) => !lost.has(r.id)));
      setTotal((t) => Math.max(0, t - n));
    },
    onReload: () => { if (listens) refresh(); },
  }, shownIds);
  useEffect(() => () => { if (liveTimer.current) clearTimeout(liveTimer.current); }, []);

  // Kept on the server per person, and known at the first render, so the table never renders twice.
  const collapseKey = prefKey("collapsed", board.key, view.key);
  const [collapsedList, setCollapsedList] = usePreference<string[]>(data.state.groupBy ? collapseKey : null, data.prefs[collapseKey] as string[] | undefined,
    { fallback: [], legacy: `sechura:${collapseKey}`, parse: asStrings, empty: (v) => !v.length });
  const collapsed = useMemo<ReadonlySet<string>>(() => new Set(collapsedList), [collapsedList]);
  const setCollapsed = useCallback((s: ReadonlySet<string>) => setCollapsedList([...s]), [setCollapsedList]);
  const toggleSection = useCallback((sk: string) => {
    const next = new Set(collapsed);
    if (next.has(sk)) next.delete(sk); else next.add(sk);
    setCollapsedList([...next]);
  }, [collapsed, setCollapsedList]);
  const sectionMore = useCallback(async (key: unknown): Promise<RecordRow[]> => {
    const sk = JSON.stringify(key ?? null);
    const s = sections?.find((x) => JSON.stringify(x.key ?? null) === sk);
    if (!s) return [];
    const res = await attempt(loadSectionRowsAction(board.key, params, key, s.loaded ? s.nextCursor : null));
    if (!res.ok || !res.data) { toast(res.error ?? "Couldn't load more records.", { tone: "danger" }); return []; }
    const page = res.data;
    const added = page.rows.filter((r) => !s.rows.some((y) => y.id === r.id));
    setSections((ss) => ss && ss.map((x) => (JSON.stringify(x.key ?? null) !== sk ? x : {
      ...x, loaded: true, nextCursor: page.nextCursor, rows: [...x.rows, ...page.rows.filter((r) => !x.rows.some((y) => y.id === r.id))],
    })));
    setChildCounts((c) => ({ ...c, ...page.childCounts }));
    return added;
  }, [sections, board.key, params]);
  /** The group's value as a create value, where the grouped field can take one. */
  const groupValues = (key: unknown): Record<string, unknown> => {
    if (!groupField || key === null || key === undefined) return {};
    const f = defs.fields.find((x) => x.key === groupField);
    return f && ["status", "select", "person", "team", "checkbox"].includes(f.type) ? { [groupField]: key } : {};
  };
  // `at: "top"` lands the record first in its group.
  const addInSection = useCallback(async (key: unknown, t: string, at: "top" | "end" = "end") => {
    const res = await createRecordAction({ board: board.key, params: newParams, title: t, values: groupValues(key), ...(at === "top" ? { place: "top" as const } : {}) });
    if (!res.ok || !res.data) { toast(res.error ?? "The record wasn't created.", { tone: "danger" }); return false; }
    const made = res.data;
    const sk = JSON.stringify(key ?? null);
    if (!sections) setRows((rs) => (at === "top" ? [made, ...rs] : [...rs, made]));
    else setSections((ss) => ss && ss.map((x) => (JSON.stringify(x.key ?? null) === sk ? { ...x, count: x.count + 1, rows: at === "top" ? [made, ...x.rows] : [...x.rows, made] } : x)));
    setTotal((n) => n + 1);
    // The row is on screen, unless its group is folded away.
    if (collapsed.has(sk)) toast(`${made.displayId} created.`, { tone: "success", id: CREATED_TOAST, action: { label: "Open", onClick: () => openRecord(made.id) } });
    return true;
  }, [board.key, groupField, sections, collapsed, newParams]); // eslint-disable-line react-hooks/exhaustive-deps
  const addChild = useCallback(async (parent: RecordRow, t: string) => {
    const target = data.subBoards[0];
    if (!target) return null;
    const res = await createRecordAction({ board: target.key, title: t, parentId: parent.id });
    if (!res.ok || !res.data) { toast(res.error ?? "The sub-item wasn't added.", { tone: "danger" }); return null; }
    setChildCounts((c) => ({ ...c, [parent.id]: (c[parent.id] ?? 0) + 1 }));
    toast(`${res.data.displayId} added under ${parent.displayId}.`, { tone: "success" });
    return res.data;
  }, [data.subBoards]);
  const columnAction = useCallback((key: string, action: "asc" | "desc" | "group" | "hide") => {
    const attr = isAttrColumn(defs, key);
    const operand = attr ? { attr: key as "number" } : { field: key };
    const shown = data.state.columns ?? view.definition.columns;
    if (action === "hide") return navigate({ ...data.state, columns: shown.filter((k) => k !== key) });
    if (action === "group") return navigate({ ...data.state, groupBy: { field: key } });
    navigate({ ...data.state, sort: [{ operand, dir: action }, ...data.state.sort.filter((x) => operandKey(x.operand) !== operandKey(operand))] });
  }, [data.state, view.definition.columns]); // eslint-disable-line react-hooks/exhaustive-deps

  // Old links to the Columns page land here through `?panel=columns`.
  const [columnsOpen, setColumnsOpen] = useState(initialPanel === "columns" && data.canSaveView);
  /** The column a header's "Settings" opened the drawer at. */
  const [columnsAt, setColumnsAt] = useState<string | null>(null);
  function openColumns(open: boolean) {
    setColumnsOpen(open);
    if (!open) setColumnsAt(null);
    const sp = new URLSearchParams(window.location.search);
    if (open) sp.set("panel", "columns"); else sp.delete("panel");
    const qs = sp.toString();
    window.history.replaceState(null, "", `${pathname}${qs ? `?${qs}` : ""}`);
  }

  // Changes `?record=` without a server round trip.
  const [recordId, setRecordId] = useState<Id | null>(initialRecord);
  const openId = useRef(recordId);
  openId.current = recordId;
  /** This page added the card's history entry, so closing steps back. Not kept in history.state: a refresh rewrites that. */
  const pushed = useRef(false);
  // The card is a history entry, as an address with ?record= is: Back closes it, Forward opens it again, and
  // closing a card this page opened steps back rather than leaving a dead entry.
  useEffect(() => {
    const onPop = () => { const id = new URLSearchParams(window.location.search).get("record"); pushed.current = id !== null; setRecordId(id); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  function openRecord(id: Id) {
    // A card opened from a card (a duplicate, a created row's Open) takes its place: one entry, so closing steps back to the board.
    if (openId.current !== null) return showRecord(id);
    setRecordId(id);
    pushed.current = true;
    window.history.pushState(null, "", `${pathname}?${query(data.state, { record: id })}`);
  }
  /** Previous / next (and a related record) in the open drawer: the address follows without a new history entry. */
  function showRecord(id: Id) {
    setRecordId(id);
    window.history.replaceState(null, "", `${pathname}?${query(data.state, { record: id })}`);
  }
  function closeRecord() {
    setRecordId(null);
    if (pushed.current) { pushed.current = false; window.history.back(); }
    else window.history.replaceState(null, "", `${pathname}?${query(data.state)}`);
  }

  const [newView, setNewView] = useState(false);
  const [colouring, setColouring] = useState(false);
  async function createView(v: NewView): Promise<boolean> {
    const res = await saveViewAction({ board: board.key, ...v, createOnly: true });
    if (!res.ok) { toast(res.error ?? "The view wasn't saved.", { tone: "danger" }); return false; }
    if (!res.data && res.details?.proposalId) { toast(sentForApproval(res.details.needs), { tone: "success" }); return true; }
    startTransition(() => router.push(`${pathname}?view=${v.key}`));
    return true;
  }
  const saveCard = useCallback((recordId: Id, column: string, value: unknown, expectedVersion: number) => saveCellAction({ recordId, expectedVersion, column, value }), []);
  const moveDates = useCallback((recordId: Id, expectedVersion: number, set: Record<string, unknown>) => setDatesAction({ recordId, expectedVersion, set }), []);
  const loadCalendar = useCallback(async (from: string, to: string) => {
    const res = await attempt(loadCalendarAction(board.key, params, from, to));
    return res.ok && res.data ? res.data : null;
  }, [board.key, params]);
  const loadTimeline = useCallback(async (cursor: string, want: number) => {
    const res = await attempt(loadTimelineAction(board.key, params, cursor, want));
    return res.ok && res.data ? res.data : null;
  }, [board.key, params]);


  const tableRows = useMemo(() => (sections ? sections.flatMap((x) => x.rows) : rows), [sections, rows]);
  const [kanbanNav, setKanbanNav] = useState<KanbanNav | null>(null);
  const drawerSequence = useMemo(() => (view.kind === "kanban" && data.kanban && !data.kanban.lanes
    ? kanbanNav?.order ?? data.kanban.columns.flatMap((c) => c.rows.map((r) => r.id))
    : data.table ? tableRows.map((r) => r.id) : undefined), [view.kind, data.kanban, data.table, tableRows, kanbanNav]);
  const drawerPaging = useMemo((): DrawerPaging | undefined => {
    if (view.kind === "kanban") return kanbanNav ?? undefined;
    if (!data.table) return undefined;
    if (!sections) return { has: (id) => !!cursor && rows.at(-1)?.id === id, load: async () => (await loadMore())[0]?.id ?? null };
    // A group's own rows first; then a following group whose rows haven't been asked for yet.
    const after = (id: Id) => {
      const at = sections.findIndex((s) => s.rows.at(-1)?.id === id);
      if (at < 0) return null;
      const own = sections[at]!;
      if (own.loaded ? !!own.nextCursor : own.rows.length < own.count) return own;
      const nextGroup = sections.slice(at + 1).find((s) => s.count > 0);
      return nextGroup && !nextGroup.loaded ? nextGroup : null;
    };
    return { has: (id) => !!after(id), load: async (id) => { const s = after(id); return s ? (await sectionMore(s.key))[0]?.id ?? null : null; } };
  }, [view.kind, kanbanNav, data.table, sections, cursor, rows, loadMore, sectionMore]);

  const confirm = useConfirm();
  const { change: configure } = useConfigure();
  const loaded = useMemo(() => new Map<Id, string>(sections
    ? sections.flatMap((x) => x.rows.map((r) => [r.id, JSON.stringify(x.key ?? null)] as const))
    : rows.map((r) => [r.id, ""] as const)), [sections, rows]);
  const groupCount = useCallback((sk: string) => sections?.find((x) => JSON.stringify(x.key ?? null) === sk)?.count ?? 0, [sections]);
  const selection = useRowSelection({ resetKey: `${view.key}?${query(data.state)}`, total, groupCount, loaded });
  const [failedCells, setFailedCells] = useState<ReadonlySet<string>>(new Set());
  // Loaded on first use: first paint doesn't carry them.
  const cellsCtx = { board: board.key, params: writeParams, grouped: !!sections, defs, confirm, configure, refresh, setFailedCells };
  const latestCells = useRef(cellsCtx);
  latestCells.current = cellsCtx;
  const writeCells = useCallback(async (req: CellsRequest) => (await import("./table/cells-client")).writeCells(latestCells.current, req), []);
  const addLines = useCallback((key: unknown, lines: string[]) => void writeCells({
    kind: "paste", recordIds: [], columns: ["title"], grid: lines.map((l) => [l]), dropped: 0, ...(key !== undefined ? { group: { key } } : {}),
  }), [writeCells]);
  const duplicateGroup = useCallback(async (key: unknown) => (await import("./table/cells-client")).duplicateGroup(latestCells.current, key), []);

  const { tableConfig, overlay, filterSeed, labels, columns: shownColumns, columnsApi } = useTableConfig({ data, navigate, commitCell, collapsed, setCollapsed, rows: tableRows,
    me: data.me, onDuplicateGroup: (k) => void duplicateGroup(k), onColumnSettings: (key) => { setColumnsAt(key); openColumns(true); } });

  const dirty = isDirty(data.state, view.definition);
  const filtered = !!data.state.filter || !!data.state.search;
  const clearFilter = () => navigate({ ...data.state, filter: null, search: "" });
  // A table or kanban you can add to stays itself when empty; the placeholder is for a reader, or a search that
  // found nothing.
  const empty = data.canEdit && !filtered && (view.kind === "table" || (view.kind === "kanban" && !data.kanban!.lanes)) ? false
    : view.kind === "table" ? total === 0 && rows.length === 0
    : view.kind === "kanban" ? !filtered && (data.kanban!.lanes ? data.kanban!.lanes.length === 0 : data.kanban!.columns.every((c) => c.count === 0))
    : view.kind === "gallery" ? data.gallery!.total === 0 : false;
  const noun = defs.name.toLowerCase();
  // The type's own plural, else the name and "s".
  const nouns = nounsOf(defs).many.toLowerCase();
  const filter: ViewFilter | undefined = filtered ? { nouns, clear: clearFilter } : undefined;
  // "New group" where the table is grouped by a status or a dropdown, whose labels are its groups.
  const groupedBy = groupField && view.kind === "table" ? defs.fields.find((f) => f.key === groupField && (f.type === "status" || f.type === "select")) ?? null : null;
  const newItem = data.canEdit && view.kind !== "form" ? (
    <NewItemButton noun={noun} nouns={nouns} onNew={() => setComposing("item")}
      onNewGroup={groupedBy && data.config.canPropose ? () => setComposing("group") : undefined}
      onImport={() => setImporting(true)} />
  ) : null;
  const firstRecord = (
    <EmptyState bare title={`No ${nouns} yet`} hint={`Add the first ${noun} to start the board, or bring in a list you already have.`}
      action={<><button type="button" className="fx-btn fx-btn-primary fx-btn-sm" onClick={() => setComposing("item")}><Plus size={16} strokeWidth={1.75} aria-hidden />New {noun}</button>
        <button type="button" className="fx-btn fx-btn-sm" onClick={() => setImporting(true)}>Import</button></>} />
  );
  const firstSection = view.kind === "table" && sections?.length ? sections[0]! : null;
  // Closing the composer gives focus back to the button that opened it.
  const closeComposer = () => { setComposing(null); requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".sx-new-main")?.focus()); };
  const composer = composing === "group" && groupedBy ? <NewGroupComposer field={groupedBy} defs={defs} onClose={closeComposer} />
    : composing === "item" ? (
      <NewItemComposer noun={noun} onAdd={add} onClose={closeComposer}
        target={firstSection && data.state.groupBy ? (() => { const l = groupLabel(firstSection.key, data.state.groupBy!, defs, data.people, data.teams); return { label: l.label, colour: l.colour ?? null }; })() : null}
        onPasteLines={view.kind === "table" ? (lines) => addLines(firstSection ? firstSection.key : undefined, lines) : undefined} />
    ) : null;
  const exporter = useExport({ boardKey: board.key, viewName: view.name, searching: !!data.state.search,
    definition: { ...view.definition, filter: data.state.filter, sort: data.state.sort, groupBy: view.kind === "table" ? data.state.groupBy : null } });

  return (
    <LabelsProvider value={labels}>
    <div ref={pageRef} className="wl-page" aria-busy={pending}>

      {conflict && <ChangedField conflict={conflict} people={data.people} take={() => setConflict(null)}
        keep={() => { setConflict(null); void commitAgain(conflict.row, conflict.column, conflict.value); }} />}
      <BoardHeader data={data} project={project} onOpen={openRecord}
        onColumns={data.canSaveView ? () => { setColumnsAt(null); openColumns(true); } : undefined}
        onImport={data.canEdit ? () => setImporting(true) : undefined}
        onExport={data.canExport ? (f) => void exporter.run(f) : undefined} exporting={exporter.busy} />
      {importing && <ImportButton boardKey={board.key} defs={defs} onDone={refresh} open={importing} onOpenChange={setImporting} />}

      <ViewBar boardKey={board.key} views={data.views} view={view} defs={defs} people={data.people} state={asked} lead={newItem} filterSeed={filterSeed}
        dirty={dirty && view.kind !== "form"} saving={saving} onNewView={data.canSaveView ? () => setNewView(true) : undefined}
        // Your own personal view saves directly; a locked shared view only for its board's owner or an admin.
        canSave={canSave}
        onState={navigate} onReset={() => navigate({ ...view.definition, search: "" })} onSave={() => void saveView()}
        count={view.kind === "table" ? <span className="sx-board-count fx-num" aria-live="polite">{total.toLocaleString("en-GB")} {total === 1 ? noun : nouns}</span> : undefined}
        onColourRows={view.kind === "table" && view.id && data.config.canPropose && !view.personal ? () => setColouring(true) : undefined}
        display={view.kind === "kanban" && canSave && hasFiles ? <CardSettings defs={defs} busy={saving}
          look={{ coverField: view.definition.kanban?.coverField ?? null, fit: view.definition.kanban?.fit ?? "crop" }} onChange={(l) => void saveLook(l)} /> : undefined}
        onSettings={canSave ? () => setSettingsOpen(true) : undefined}
        menu={{ definition: definitionFrom(data.state, view.definition), canKeepPersonal: data.canKeepPersonal, canLockViews: data.canLockViews,
          onGo: (key) => startTransition(() => { router.replace(key ? `${pathname}?view=${key}` : pathname, { scroll: false }); router.refresh(); }) }} />
      {composer}
      {data.notice && <Alert className="sx-view-note" tone="info" size="sm">{data.notice}</Alert>}
      {data.publicLink === "paused" && data.config.canPropose && (
        <Alert className="sx-view-note" tone="warning" size="sm" action={data.canLockViews ? <button type="button" className="fx-btn fx-btn-sm" onClick={() => setSharing(true)}>Check and resume</button> : undefined}>
          This view&apos;s public link is paused, because the view changed after it was shared. Visitors see “This link isn&apos;t available”.{data.canLockViews ? "" : " The board's owner or a manager can turn it on again."}
        </Alert>
      )}
      {sharing && <ShareDialog boardKey={board.key} viewKey={view.key} viewName={view.name} open={sharing} onOpenChange={setSharing} />}
      {boardChanged && (
        <Alert className="sx-view-note" tone="info" size="sm" action={<button type="button" className="fx-btn fx-btn-sm" onClick={refresh}>Show them</button>}>This board has new changes.</Alert>
      )}

      {/* Where the view starts; everything above it is measured into --sx-view-top (useViewTop). */}
      <span className="sx-view-mark" aria-hidden="true" />
      <PartBoundary key={view.key} what="This view" onRetry={refresh}>
      {empty ? (
        filter ? <NoMatch filter={filter} /> :
        <EmptyState title={`No ${nouns} yet`} hint={data.canEdit ? `Add the first ${noun} to start the board.` : "Nothing's been added to this board yet."}
          action={data.canEdit ? <button type="button" className="fx-btn fx-btn-primary fx-btn-sm" onClick={() => setComposing("item")}><Plus size={16} strokeWidth={1.75} aria-hidden />New {noun}</button> : undefined} />
      ) : data.workload ? (
        <WorkloadView data={data.workload} filter={filter} api={workloadApi} onWindow={setWindow} onOpen={openRecord} onChanged={refresh} />
      ) : data.dispatch ? (
        <DispatchView data={data.dispatch} filter={filter} canEdit={data.canEdit} onWindow={setWindow} onOpen={openRecord} onChanged={refresh}
          move={(m) => moveJobAction({ board: board.key, view: view.key, ...m })} />
      ) : view.kind === "table" ? (
        <TableView {...tableConfig} empty={!filtered && !sections && total === 0 && !rows.length ? firstRecord : undefined} initialRect={tableRect} defs={defs} columns={shownColumns} subColumns={view.definition.subColumns} rows={tableRows} total={total} groupBy={data.state.groupBy} groups={data.table!.groups}
          sections={sections} collapsed={collapsed} onToggleSection={toggleSection} onSectionMore={(k) => void sectionMore(k)} onAddInSection={addInSection}
          childCounts={childCounts} loadChildren={loadChildren} onAddChild={data.subBoards.length ? addChild : undefined}
          onColumnAction={columnAction} noun={noun} nouns={nouns}
          people={data.people} teams={data.teams} accounts={data.accounts} hasMore={!!cursor} onLoadMore={() => void loadMore()}
          onCommit={commitCell} onOpen={openRecord} canEdit={data.canEdit}
          onPlace={data.canEdit ? placeRow : undefined} onClearSort={() => navigate({ ...data.state, sort: [] })}
          selection={data.canEdit ? selection : undefined} onCells={(req) => void writeCells(req)} failedCells={failedCells} onAddLines={addLines}
          linkApi={data.canEdit ? linkApi : undefined} onRow={replaceRow} />
      ) : view.kind === "calendar" ? (
        <CalendarView data={data.calendar!} filter={filter} canEdit={data.canEdit} onOpen={openRecord} move={moveDates} load={loadCalendar} noun={defs.name}
          onAdd={async (_day, t, values) => {
            const res = await createRecordAction({ board: board.key, params: newParams, title: t, values });
            if (!res.ok || !res.data) { toast(res.error ?? "The record wasn't created.", { tone: "danger" }); return false; }
            return true;
          }} />
      ) : view.kind === "timeline" ? (
        <TimelineView data={data.timeline!} filter={filter} board={board.key} onChanged={refresh}
          checkboxes={defs.fields.filter((f) => f.type === "checkbox" && !f.archivedAt)} canConfigure={data.config.canPropose || data.config.instant.board} canEdit={data.canEdit} onOpen={openRecord} move={moveDates} setDependency={setDependency}
          loadMore={loadTimeline} queryKey={query(data.state)} />
      ) : view.kind === "chart" ? (
        <ChartView data={data.chart!} filter={filter} groupBy={data.state.groupBy ?? view.definition.groupBy!} defs={defs} people={data.people} teams={data.teams} />
      ) : view.kind === "form" ? (
        <FormPanel key={view.id ?? view.key} form={data.form!} canCreate={data.canCreate} isAdmin={data.canApprove}
          submit={(input) => attempt(submitFormAction({ board: board.key, view: view.key, ...input }))}
          saveEmbed={(settings) => attempt(setFormEmbedAction({ board: board.key, view: view.key, ...settings }))}
          publish={() => attempt(publishFormAction({ board: board.key, view: view.key }))} unpublish={() => attempt(unpublishFormAction({ board: board.key, view: view.key }))}
          onSettings={canSave ? saveForm : undefined}
          askable={canSave ? defs.fields.filter((f) => !f.archivedAt && (FORM_FIELD_TYPES as readonly string[]).includes(f.type)) : undefined} />
      ) : view.kind === "gallery" ? (
        <GalleryView defs={defs} data={data.gallery!} filter={filter} columns={data.state.columns ?? view.definition.columns} groupBy={data.state.groupBy}
          people={data.people} teams={data.teams} onOpen={openRecord} canEdit={data.canEdit} save={saveCard} linkApi={data.canEdit ? linkApi : undefined}
          pillField={view.definition.colourBy}
          queryKey={queryKey} loadPage={async (c, groupKey, want) => {
            const res = await attempt(loadGalleryPageAction(board.key, params, c, groupKey, want));
            if (!res.ok || !res.data) { toast(res.error ?? "Couldn't load more records.", { tone: "danger" }); return null; }
            return res.data;
          }}
          settings={canSave ? <CardSettings defs={defs} busy={saving} look={{ coverField: data.gallery!.settings.coverField, fit: data.gallery!.settings.fit, size: data.gallery!.settings.size }} onChange={(l) => void saveLook(l)} /> : undefined} />
      ) : data.kanban!.lanes ? (
          <Swimlanes hiddenStages={kanbanHiding.hiddenStages} defs={defs} field={data.kanban!.field} lanes={data.kanban!.lanes} groupBy={data.state.groupBy!} cardFields={data.state.columns ?? view.definition.columns}
            laneField={groupField ? defs.fields.find((f) => f.key === groupField) ?? null : null}
            covers={data.kanban!.covers} coverFit={view.definition.kanban?.fit}
            people={data.people} teams={data.teams} canEdit={data.canEdit} onOpen={openRecord} filtered={filtered} landsOnTop={!data.state.sort.length}
            save={data.canEdit ? saveCard : undefined} linkApi={data.canEdit ? linkApi : undefined}
            move={(recordId, set, expectedVersion) => moveCardAction({ recordId, set, expectedVersion })}
            loadLane={async (laneKey) => {
              const res = await attempt(loadLaneAction(board.key, params, laneKey));
              if (!res.ok || !res.data) { toast(res.error ?? "Couldn't load that lane.", { tone: "danger" }); return null; }
              return res.data;
            }}
            queryKey={queryKey} loadCell={async (laneKey, stageId, c, want) => {
              const res = await attempt(loadLaneCellAction(board.key, params, laneKey, stageId, c, want));
              if (!res.ok || !res.data) { toast(res.error ?? "Couldn't load more records.", { tone: "danger" }); return null; }
              return res.data;
            }}
            onAdd={data.canEdit ? async (stageKey, laneKey, t) => {
              const res = await createRecordAction({ board: board.key, params: newParams, title: t, values: { [data.kanban!.field.key]: stageKey, ...groupValues(laneKey) } });
              if (!res.ok || !res.data) { toast(res.error ?? "The record wasn't created.", { tone: "danger" }); return null; }
              return res.data;
            } : undefined} />
      ) : (
        <KanbanView defs={defs} field={data.kanban!.field} columns={data.kanban!.columns} cardFields={data.state.columns ?? view.definition.columns}
          people={data.people} teams={data.teams} canEdit={data.canEdit} onOpen={openRecord} filtered={filtered} landsOnTop={!data.state.sort.length}
          onAdd={data.canEdit ? async (stageKey: string, t: string) => {
            const res = await createRecordAction({ board: board.key, params: newParams, title: t, values: { [data.kanban!.field.key]: stageKey }, place: "top" });
            if (!res.ok || !res.data) { toast(res.error ?? "The record wasn't created.", { tone: "danger" }); return null; }
            return res.data;
          } : undefined}
          move={(recordId, stage, expectedVersion) => moveStageAction({ recordId, statusField: data.kanban!.field.key, stage, expectedVersion })}
          place={data.canEdit ? (recordId, place, stage, expectedVersion) => placeRecordAction({ board: board.key, params, recordId, place,
            ...(stage ? { set: { column: data.kanban!.field.key, value: stage }, expectedVersion } : {}) }) : undefined}
          onClearSort={() => navigate({ ...data.state, sort: [] })}
          queryKey={queryKey} loadMore={loadColumn} covers={data.kanban!.covers} coverFit={view.definition.kanban?.fit}
          save={data.canEdit ? saveCard : undefined} linkApi={data.canEdit ? linkApi : undefined} fold={{ key: prefKey("folded", board.key, view.key), value: data.prefs[prefKey("folded", board.key, view.key)] as string[] | undefined }}
          onNav={setKanbanNav}
          {...kanbanHiding} />
      )}
      </PartBoundary>

      {/* Here before anything is picked: a line that arrives with its words in it isn't read out. */}
      {view.kind === "table" && <span className="fx-sr-only" role="status">{selection.count > 0 ? `${selection.count.toLocaleString("en-GB")} selected` : ""}</span>}
      {/*
       * In the page's flow, so it sits above the table's own sideways bar and centres on the board, not the window
       * (sechura-configure.css).
       */}
      {view.kind === "table" && selection.count > 0 && (
        <BatchBar board={board.key} params={writeParams} defs={defs} people={data.people} teams={data.teams} selection={selection} canExport={data.canExport} canArchive={data.canArchive} client={data.client?.name}
          loadedInScope={() => { const v = selection.value; return "all" in v ? [...loaded].filter(([, sk]) => v.sk === null || v.sk === sk).map(([id]) => id) : []; }}
          numbersOf={(ids) => tableRows.filter((r) => ids.includes(r.id)).map((r) => r.number)}
          groupField={groupField ? defs.fields.find((f) => f.key === groupField && ["status", "select", "person", "team", "checkbox"].includes(f.type)) ?? null : null}
          groupTargets={tableConfig.groupTargets ?? null}
          definition={{ ...view.definition, filter: data.state.filter, sort: data.state.sort, groupBy: data.state.groupBy }} viewName={view.name}
          onDone={refresh} archived={tableRows.length > 0 && tableRows.every((r) => r.archivedAt)}
          onShowSkipped={(numbers) => navigate({ ...data.state, filter: { op: "in", left: { attr: "number" }, right: numbers } })} />
      )}
      {newView && <NewViewDialog defs={defs} views={data.views} open={newView} onOpenChange={setNewView} onCreate={createView} />}
      {settingsOpen && <ViewSettings key={`${view.personal ? "p" : "s"}:${view.key}`} defs={defs} view={view} boardKey={board.key} onSave={saveSettings} onClose={() => setSettingsOpen(false)}
        instant={view.personal || data.config.instant.board} hasSubItems={view.kind === "table"} />}

      {overlay}
      {columnsOpen && <ColumnsDrawer key={columnsAt ?? ""} api={columnsApi} board={board.key} viewName={view.name} focus={columnsAt}
        dirty={dirty && view.kind !== "form"} canSave={canSave} onSave={() => void saveView()} onClose={() => openColumns(false)} />}
      {colouring && <ColourRules defs={defs} people={data.people} viewKey={view.key} columns={shownColumns} rules={view.definition.colouring ?? []} onClose={() => setColouring(false)} />}
      {/*
       * The address names the copy before the board refreshes. The other way round, the refresh landed after the
       * address had changed and Next reloaded the whole page.
       */}
      {recordId !== null && <RecordDrawer recordId={recordId} initial={initialCard} load={loadRecordCardAction} api={{ ...api, opened: (row) => { openRecord(row.id); refresh(); } }} onClose={closeRecord}
        sequence={drawerSequence} onNavigate={showRecord} paging={drawerPaging}
        onChange={(row) => { replaceRow(row); if (view.kind !== "table") refresh(); }} />}
    </div>
    </LabelsProvider>
  );
}
