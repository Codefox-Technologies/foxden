"use client";

import { Alert } from "@/packages/brand/react/Notice";
import { LoadFailed } from "@/components/views/ViewStates";
import { attempt, attempting } from "@/lib/ui/attempt";
import { useClock } from "@/components/shell/WorkspaceContext";
import { useActionState, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Building2, CalendarClock, CalendarPlus, ChevronRight, Copy, Eye, EyeOff, GripVertical, Hash, Lock, Plus, Replace, Search, Sigma, Sparkles, Trash2, Type, UserPen, UserPlus } from "lucide-react";
import type { FieldDef } from "@/lib/core/types";
import { kindLabel } from "@/lib/ui/board-builder";
import { convertTargets, insertColumn } from "@/lib/ui/inplace";
import { holdsValue, isCalculated } from "@/lib/ui/field-kinds";
import type { ColumnsPanelContext } from "@/lib/ui/configure";
import { Dialog, DialogContent, DrawerHeader, useConfirm } from "@/packages/brand/react/Dialog";
import { ICON_SM } from "@/components/ui/icons";
import { Select } from "@/components/ui/Select";
import { ATTR_LABELS, attrColumnKeys, attrLabel } from "@/components/views/table/columns";
import { columnsPanelAction } from "@/app/(work)/configure-actions";
import { saveChangeSetAction, type BuilderState } from "@/app/(work)/settings/actions";
import type { ColumnsApi } from "./BoardConfig";
import { ColumnSettingsBody } from "./ColumnSettings";
import { ColumnTypePicker } from "./ColumnTypePicker";
import { ColumnPermissions } from "./ColumnPermissions";
import { ComputedFieldBuilder } from "./ComputedFieldBuilder";
import { useSortable } from "@/components/dnd/sortable";
import { kindIcon } from "./kinds";
import { useConfigure, verb } from "./useConfigure";

/**
 * Nothing here decides anything: column edits go through useConfigure (applied or proposed), and show, hide
 * and order through the view (ColumnsApi).
 */

type Page = { kind: "list" } | { kind: "column"; key: string; fresh?: boolean } | { kind: "add"; type?: string } | { kind: "calculated" };

const PINNED = ["number", "title"];
const ATTR_ICONS: Record<string, typeof Hash> = { number: Hash, title: Type, created_at: CalendarPlus, updated_at: CalendarClock, client_account: Building2, created_by: UserPlus, updated_by: UserPen };
const SHOWS_COLUMNS = ["table", "kanban", "gallery"];

export function ColumnsDrawer({ api, board, viewName, dirty, canSave, onSave, onClose, focus = null }: {
  api: ColumnsApi; board: string; viewName: string;
  /** The view differs from what's saved, and this person may Save view. */
  dirty: boolean; canSave: boolean; onSave: () => void;
  onClose: () => void;
  focus?: string | null;
}) {
  const { change, instant, canPropose } = useConfigure();
  const confirm = useConfirm();
  const [ctx, setCtx] = useState<ColumnsPanelContext | null>(null);
  const [page, setPage] = useState<Page>(focus ? { kind: "column", key: focus } : { kind: "list" });
  const [query, setQuery] = useState("");
  const [perms, setPerms] = useState<FieldDef | null>(null);
  const live = useRef<HTMLParagraphElement>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const load = () => void attempt(columnsPanelAction({ board })).then((r) => {
    if (r.ok && r.data) setCtx(r.data);
    setUnread(r.ok && r.data ? null : r.error ?? "This board's columns couldn't be read.");
  });
  useEffect(load, [board]); // eslint-disable-line react-hooks/exhaustive-deps

  const { defs } = api;
  const shows = SHOWS_COLUMNS.includes(api.kind);
  const fields = useMemo(() => defs.fields.filter((f) => !f.archivedAt).sort((a, b) => a.position - b.position), [defs.fields]);
  const deleted = defs.fields.filter((f) => f.archivedAt);
  const known = (k: string) => !!ATTR_LABELS[k] || fields.some((f) => f.key === k && holdsValue(f));
  const shown = shows ? api.columns.filter(known) : [];
  const pinned = shown.filter((k) => PINNED.includes(k));
  const movable = shows ? shown.filter((k) => !PINNED.includes(k)) : fields.map((f) => f.key);
  const hidden = shows ? [
    ...attrColumnKeys(defs).filter((k) => k !== "title" && !shown.includes(k)),
    ...fields.filter((f) => !shown.includes(f.key)).map((f) => f.key),
  ] : [];
  const fieldOf = (k: string) => fields.find((f) => f.key === k) ?? null;
  const nameOf = (k: string) => fieldOf(k)?.name ?? attrLabel(defs, k);
  const q = query.trim().toLowerCase();
  const matches = (k: string) => !q || nameOf(k).toLowerCase().includes(q) || kindLabel(fieldOf(k)?.type ?? "").toLowerCase().includes(q);
  const say = (text: string) => { if (live.current) live.current.textContent = text; };

  const order = (nextMovable: string[]) => [...pinned, ...nextMovable];
  async function move(key: string, to: number) {
    const from = movable.indexOf(key);
    if (from < 0 || to < 0 || to >= movable.length || to === from) return;
    const next = movable.filter((k) => k !== key);
    next.splice(to, 0, key);
    say(`${nameOf(key)} moved to position ${to + 1} of ${movable.length}.`);
    if (shows) await api.setColumns(order(next), `Moved ${nameOf(key)}`, key);
    else await api.reorderType(next, key);
  }
  async function setShown(key: string, on: boolean) {
    const next = on ? (key === "number" ? ["number", ...shown] : insertColumn(shown, key)) : shown.filter((k) => k !== key);
    say(`${nameOf(key)} ${on ? "shown" : "hidden"} in ${viewName}.`);
    await api.setColumns(next, `${on ? "Showed" : "Hid"} ${nameOf(key)}`);
  }
  function gripKeys(e: KeyboardEvent, key: string) {
    const at = movable.indexOf(key);
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      void move(key, at + (e.key === "ArrowUp" ? -1 : 1)).then(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-grip="${key}"]`)?.focus()));
    }
  }

  // On a view without columns, the order is the type's: only someone who can propose moves it.
  const canMove = shows || canPropose;
  // The arrow keys on the grip are the keyboard path.
  const sort = useSortable({ kind: "sx-cols-row", ids: movable, axis: "vertical", enabled: canMove && !q, onMove: (key, to) => move(key, to) });
  const row = (key: string, opts: { draggable: boolean; visible: boolean | null }) => {
    const f = fieldOf(key);
    const Icon = f ? kindIcon(f.type) : ATTR_ICONS[key] ?? Hash;
    const attr = !f;
    const at = movable.indexOf(key);
    return (
      <li key={key} className="sx-cols-row" data-hidden={opts.visible === false || undefined} data-column={key}
        {...(opts.draggable && canMove ? sort.item(key) : {})}>
        {opts.draggable && canMove ? (
          <button ref={sort.handle(key)} type="button" className="sx-cols-grip" data-grip={key} aria-label={`Move ${nameOf(key)}`}
            aria-describedby="cols-grip-help" title="Drag, or use the arrow keys" onKeyDown={(e) => gripKeys(e, key)}>
            <GripVertical {...ICON_SM} aria-hidden />
          </button>
        ) : <span className="sx-cols-grip" aria-hidden="true">{key === "title" ? <Lock {...ICON_SM} /> : null}</span>}
        <span className="sx-cols-kind" data-attr={attr || undefined} aria-hidden="true"><Icon {...ICON_SM} /></span>
        {attr || !canPropose ? (
          <span className="sx-cols-name"><span className="sx-cols-label">{nameOf(key)}</span><span className="sx-cols-type">{attr ? "Built in" : kindLabel(f!.type)}</span></span>
        ) : (
          <button type="button" className="sx-cols-name sx-cols-open" aria-label={`Edit ${f!.name}`} onClick={() => setPage({ kind: "column", key })}>
            <span className="sx-cols-label">{f!.name}</span>
            <span className="sx-cols-type">{kindLabel(f!.type)}{f!.required ? " · required" : ""}{isCalculated(f!) ? " · calculated" : ""}</span>
            {f!.description ? <span className="sx-cols-desc">{f!.description}</span> : null}
          </button>
        )}
        {opts.visible !== null && key !== "title" && (f ? holdsValue(f) : true) ? (
          <button type="button" className="sx-cols-eye" aria-pressed={opts.visible} aria-label={`${opts.visible ? "Hide" : "Show"} ${nameOf(key)}`}
            title={opts.visible ? `Shown in ${viewName}: press to hide` : `Hidden in ${viewName}: press to show`} onClick={() => void setShown(key, !opts.visible)}>
            {opts.visible ? <Eye {...ICON_SM} aria-hidden /> : <EyeOff {...ICON_SM} aria-hidden />}
          </button>
        ) : <span className="sx-cols-eye" aria-hidden="true" />}
        {!attr && canPropose && <ChevronRight {...ICON_SM} aria-hidden className="sx-cols-chev" />}
        {opts.draggable && canMove && at >= 0 && <span className="fx-sr-only">Position {at + 1} of {movable.length}</span>}
      </li>
    );
  };

  const field = page.kind === "column" ? fields.find((f) => f.key === page.key) ?? null : null;
  async function duplicate(f: FieldDef) {
    const key = await api.duplicate(f);
    if (key) setPage({ kind: "column", key, fresh: true });
  }
  async function remove(f: FieldDef) {
    const ok = await confirm({ title: `Delete ${f.name}?`, message: instant.type
      ? "The column goes from every view of this board. Its values are kept, and Undo or Deleted columns below bring it back."
      : "This proposes deleting it; the board's owner decides.", confirmLabel: instant.type ? "Delete column" : "Propose", tone: "danger" });
    if (!ok) return;
    const out = await change([{ op: "archive_field", objectType: defs.key, key: f.key }], { summary: `Deleted column ${f.name}` });
    if (out.status !== "error") setPage({ kind: "list" });
  }

  const subtitle = ctx
    ? `${ctx.typeName} record type${ctx.sharedWith.length ? `, also on ${ctx.sharedWith.length === 1 ? ctx.sharedWith[0] : `${ctx.sharedWith.slice(0, 2).join(", ")}${ctx.sharedWith.length > 2 ? ` and ${ctx.sharedWith.length - 2} more` : ""}`}` : ""}`
    : `${defs.name} record type`;

  return (
    <Dialog open onClose={onClose}>
      <DialogContent variant="drawer" side="right" size="md" className="sx-cols">
        <DrawerHeader title="Columns" subtitle={subtitle} />
        <p ref={live} className="fx-sr-only" aria-live="polite" />
        <p id="cols-grip-help" className="fx-sr-only">Press the up or down arrow to move the column.</p>
        {unread && <div className="sx-cols-unread"><LoadFailed onRetry={load}>{unread}</LoadFailed></div>}
        {page.kind === "list" && (
          <div className="sx-cols-body">
            <div className="sx-cols-tools">
              <label className="sx-cols-find">
                <Search {...ICON_SM} aria-hidden />
                <input type="search" aria-label="Find a column" placeholder="Find a column" value={query} onChange={(e) => setQuery(e.target.value)} />
              </label>
              {canPropose && (
                <button type="button" className="fx-btn fx-btn-primary fx-btn-sm" onClick={() => setPage({ kind: "add" })}>
                  <Plus {...ICON_SM} aria-hidden />{instant.type ? "Add a column" : "Propose a column"}
                </button>
              )}
            </div>
            {!instant.type && canPropose && <p className="sx-cols-note">Changes to columns are sent to the board&apos;s owner to approve.</p>}
            {shows ? (
              <>
                <section className="sx-cols-group" aria-labelledby="cols-shown">
                  <h3 id="cols-shown" className="sx-cols-h">Shown in {viewName}<span className="sx-cols-count">{shown.length}</span></h3>
                  <ul ref={sort.listRef} className="sx-cols-list" aria-labelledby="cols-shown" data-sorting={sort.sorting || undefined}>
                    {pinned.filter(matches).map((k) => row(k, { draggable: false, visible: true }))}
                    {movable.filter(matches).map((k) => row(k, { draggable: !q, visible: true }))}
                  </ul>
                </section>
                {hidden.length > 0 && (
                  <section className="sx-cols-group" aria-labelledby="cols-hidden">
                    <h3 id="cols-hidden" className="sx-cols-h">Hidden in {viewName}<span className="sx-cols-count">{hidden.length}</span></h3>
                    <ul className="sx-cols-list" aria-labelledby="cols-hidden">{hidden.filter(matches).map((k) => row(k, { draggable: false, visible: false }))}</ul>
                  </section>
                )}
                {!api.savesView && (
                  <div className="sx-cols-save">
                    <p>What {viewName} shows, and in what order, stays yours{canSave ? " until you save the view" : ""}.</p>
                    {dirty && canSave && <button type="button" className="fx-btn fx-btn-sm" onClick={onSave}>Save view</button>}
                  </div>
                )}
              </>
            ) : (
              <section className="sx-cols-group" aria-labelledby="cols-all">
                <h3 id="cols-all" className="sx-cols-h">In the record card&apos;s order<span className="sx-cols-count">{fields.length}</span></h3>
                <ul ref={sort.listRef} className="sx-cols-list" aria-labelledby="cols-all" data-sorting={sort.sorting || undefined}>{fields.map((f) => f.key).filter(matches).map((k) => row(k, { draggable: !q, visible: null }))}</ul>
              </section>
            )}
            {canPropose && deleted.length > 0 && (
              <details className="sx-cols-group sx-cols-deleted">
                <summary className="sx-cols-h">Deleted columns<span className="sx-cols-count">{deleted.length}</span></summary>
                <ul className="sx-cols-list" aria-label="Deleted columns">
                  {deleted.map((f) => (
                    <li key={f.key} className="sx-cols-row" data-hidden="">
                      <span className="sx-cols-grip" aria-hidden="true" />
                      <span className="sx-cols-kind" aria-hidden="true">{(() => { const I = kindIcon(f.type); return <I {...ICON_SM} />; })()}</span>
                      <span className="sx-cols-name"><span className="sx-cols-label">{f.name}</span><span className="sx-cols-type">{kindLabel(f.type)}</span></span>
                      <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => void change([{ op: "restore_field", objectType: defs.key, key: f.key }], { summary: `Restored ${f.name}` })}>
                        {verb(instant.type, "Restore")}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {canPropose && ctx && <Parents key={ctx.allowedParents.join()} typeKey={defs.key} typeName={defs.name} ctx={ctx} onSaved={load} />}
            {canPropose && ctx && (
              <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => setPage({ kind: "calculated" })}><Sigma {...ICON_SM} aria-hidden />Add a calculated column</button>
            )}
          </div>
        )}
        {page.kind === "column" && field && (
          <div className="sx-cols-body sx-cols-page">
            <button type="button" className="sx-cols-back" onClick={() => setPage({ kind: "list" })}><ArrowLeft {...ICON_SM} aria-hidden />All columns</button>
            <header className="sx-cols-page-head">
              <span className="sx-cols-kind sx-cols-kind-lg" aria-hidden="true">{(() => { const I = kindIcon(field.type); return <I {...ICON_SM} />; })()}</span>
              <div>
                <h3 className="sx-cols-page-title">{field.name}</h3>
                <p className="sx-cols-type">{kindLabel(field.type)} column{isCalculated(field) ? ", calculated" : ""}</p>
              </div>
            </header>
            {field.options.targetBoardIds && ctx?.boards && (
              <section className="sx-settings-block" aria-labelledby="cols-link-boards">
                <h4 id="cols-link-boards" className="sx-cols-sub">Connected boards</h4>
                <p className="sx-panel-note">{ctx.boards.filter((b) => field.options.targetBoardIds!.includes(b.id)).map((b) => b.name).join(", ")
                  || "No connected boards are available to you."}</p>
              </section>
            )}
            {field.type === "ai" && (
              <div className="sx-cols-actions">
                <button type="button" className="fx-btn fx-btn-sm" onClick={() => { onClose(); api.aiSettings(field.key); }}><Sparkles {...ICON_SM} aria-hidden />AI column settings</button>
                <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => { onClose(); api.aiRun(field.key); }}>Run on records…</button>
              </div>
            )}
            <ColumnSettingsBody key={field.key} field={field} defs={defs} focusName={page.fresh} onDone={() => setPage({ kind: "list" })} />
            {convertTargets(field).length > 0 && <ChangeType field={field} typeKey={defs.key} />}
            <section className="sx-settings-block" aria-labelledby="cols-more">
              <h4 id="cols-more" className="sx-cols-sub">More</h4>
              <div className="sx-cols-actions">
                {(shows ? shown.includes(field.key) : true) && (
                  <>
                    <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" disabled={movable.indexOf(field.key) <= 0} onClick={() => void move(field.key, movable.indexOf(field.key) - 1)}>
                      <ArrowUp {...ICON_SM} aria-hidden />Move up</button>
                    <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" disabled={movable.indexOf(field.key) >= movable.length - 1} onClick={() => void move(field.key, movable.indexOf(field.key) + 1)}>
                      <ArrowDown {...ICON_SM} aria-hidden />Move down</button>
                  </>
                )}
                <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => setPerms(field)}><Lock {...ICON_SM} aria-hidden />Permissions</button>
                <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => void duplicate(field)}><Copy {...ICON_SM} aria-hidden />{verb(instant.type, "Duplicate")}</button>
                <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-cols-danger" onClick={() => void remove(field)}><Trash2 {...ICON_SM} aria-hidden />{verb(instant.type, "Delete column")}</button>
              </div>
            </section>
          </div>
        )}
        {page.kind === "calculated" && ctx && (
          <div className="sx-cols-body sx-cols-page">
            <button type="button" className="sx-cols-back" onClick={() => setPage({ kind: "list" })}><ArrowLeft {...ICON_SM} aria-hidden />All columns</button>
            <ComputedFieldBuilder types={ctx.calculated} typeKey={defs.key} onAdded={(key) => setPage(instant.type ? { kind: "column", key, fresh: true } : { kind: "list" })} />
          </div>
        )}
        {page.kind === "add" && (
          <AddColumn api={api} boards={ctx?.boards} targets={ctx?.targets ?? null} typeKey={defs.key}
            after={movable[movable.length - 1] ?? null}
            onBack={() => setPage({ kind: "list" })}
            onAi={onClose}
            onAdded={(key) => setPage(key ? { kind: "column", key, fresh: true } : { kind: "list" })} />
        )}
        {perms && <ColumnPermissions field={perms} defs={defs} onClose={() => setPerms(null)} />}
      </DialogContent>
    </Dialog>
  );
}

/** Change type: the conversion matrix's targets; a big or lossy one shows what it does first (useConfigure's confirm). */
function ChangeType({ field, typeKey }: { field: FieldDef; typeKey: string }) {
  const { change } = useConfigure();
  const [open, setOpen] = useState(false);
  async function convert(to: string) {
    setOpen(false);
    await change([{ op: "convert_field", objectType: typeKey, key: field.key, toType: to, ...(to === "select" && !["multi_select", "tags"].includes(field.type) ? { options: { choices: [] } } : {}) }],
      { summary: `Changed ${field.name} from ${kindLabel(field.type)} to ${kindLabel(to)}` });
  }
  return (
    <section className="sx-settings-block" aria-labelledby="cols-type">
      <h4 id="cols-type" className="sx-cols-sub">Type</h4>
      {open ? (
        <div className="sx-cols-picker">
          <p className="sx-panel-note">Values are converted where they fit. A big or lossy change shows what happens first.</p>
          <ColumnTypePicker label={`Change ${field.name} to`} only={convertTargets(field)} onPick={(t) => void convert(t)} onCancel={() => setOpen(false)} />
        </div>
      ) : (
        <div className="sx-cols-actions">
          <span className="sx-cols-type-now">{kindLabel(field.type)}</span>
          <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => setOpen(true)}><Replace {...ICON_SM} aria-hidden />Change type</button>
        </div>
      )}
    </section>
  );
}

function AddColumn({ api, boards, targets, typeKey, after, onBack, onAi, onAdded }: {
  api: ColumnsApi; boards?: ColumnsPanelContext["boards"]; targets: Array<{ key: string; name: string }> | null; typeKey: string; after: string | null;
  onBack: () => void; onAi: () => void; onAdded: (key: string | null) => void;
}) {
  const { instant } = useConfigure();
  const [type, setType] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [target, setTarget] = useState(typeKey);
  const [scoped, setScoped] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const specific = type === "link" && scoped;
  const matches = boards?.filter((b) => `${b.name} ${b.type}`.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const [currency, setCurrency] = useState(useClock().currency);
  const [busy, setBusy] = useState(false);
  async function add(t: string, extra: { target?: string; targetBoards?: string[]; currency?: string; name?: string } = {}) {
    if (t.startsWith("ai:") || t === "progress" || t === "changed_by") { onAi(); void api.add(t, after, { name }); return; }
    setBusy(true);
    // A table shows the new column at once; a card view keeps its card fields as they are.
    // Named as typed (the key follows the name), else after its kind; rename it on its page either way.
    const key = await api.add(t, after, { ...extra, ...(name.trim() ? { name: name.trim() } : {}), inView: api.kind === "table", rename: false });
    setBusy(false);
    onAdded(key);
  }
  const needs = type === "link" || type === "dependency" || type === "currency";
  return (
    <div className="sx-cols-body sx-cols-page">
      <button type="button" className="sx-cols-back" onClick={type ? () => setType(null) : onBack}><ArrowLeft {...ICON_SM} aria-hidden />{type ? "All column types" : "All columns"}</button>
      <h3 className="sx-cols-page-title">{type ? kindLabel(type) : instant.type ? "Add a column" : "Propose a column"}</h3>
      <label className="sx-field-label sx-cols-add-name">Name
        <input className="fx-input" value={name} maxLength={200} placeholder={type ? kindLabel(type) : "Optional"} onChange={(e) => setName(e.target.value)} />
      </label>
      {!needs ? (
        <div className="sx-cols-picker">
          <ColumnTypePicker label="Add a column" onPick={(t) => (["link", "dependency", "currency"].includes(t) ? setType(t) : void add(t))} onCancel={onBack} />
        </div>
      ) : (
        <form className="sx-settings-form sx-cols-add-form" onSubmit={(e) => {
          e.preventDefault();
          if (specific) {
            if (picked.length) void add(type!, { targetBoards: picked, name: "Related records" });
            return;
          }
          void add(type!, type === "currency" ? { currency } : { target, ...(type === "link" ? { name: targets?.find((x) => x.key === target)?.name } : {}) });
        }}>
          {type === "link" && <label className="sx-check-row">
            <input type="checkbox" className="sx-check" checked={scoped} onChange={(e) => setScoped(e.target.checked)} />
            Choose specific boards
          </label>}
          {specific ? <>
            <p className="sx-panel-note">Link records from one or more boards, even if they use different record types. People only see records they can open.</p>
            <input type="search" className="fx-input" aria-label="Find boards" placeholder="Find boards" value={query} onChange={(e) => setQuery(e.target.value)} />
            <div className="sx-cols-checks" role="group" aria-label="Boards to link">
              {matches.map((b) => (
                <label key={b.key} className="sx-check-row" title={b.type}>
                  <input type="checkbox" className="sx-check" checked={picked.includes(b.key)} onChange={(e) =>
                    setPicked(e.target.checked ? [...picked, b.key] : picked.filter((k) => k !== b.key))} />
                  {b.name}
                </label>
              ))}
            </div>
            <p className="sx-cols-type" role="status">{!boards ? "Loading boards…" : !matches.length ? "No boards found." :
              picked.length ? `${picked.length} ${picked.length === 1 ? "board" : "boards"} selected` : "Choose at least one board."}</p>
          </> : type === "currency" ? (
            <label className="sx-field-label">Currency<input className="fx-input" value={currency} maxLength={3} autoFocus onChange={(e) => setCurrency(e.target.value.toUpperCase())} /></label>
          ) : (
            <div className="sx-field-label">{type === "dependency" ? "Waits for records of" : "Connects to records of"}
              {targets ? <Select label={type === "dependency" ? "Waits for records of" : "Connects to records of"} value={target}
                options={targets.map((t) => ({ id: t.key, label: t.name }))} onChange={(v) => v && setTarget(v)} /> : <span className="sx-cols-type">Loading the record types…</span>}
            </div>
          )}
          <div className="sx-settings-foot">
            <button type="button" className="fx-btn fx-btn-ghost" onClick={() => setType(null)} disabled={busy}>Back</button>
            <button type="submit" className="fx-btn fx-btn-primary" disabled={busy || (specific ? !picked.length : type === "currency" ? !/^[A-Z]{3}$/.test(currency) : !targets)}>
              {busy ? "Adding…" : verb(instant.type, "Add column")}</button>
          </div>
        </form>
      )}
    </div>
  );
}

const saveChangeSet = attempting(saveChangeSetAction);
function Parents({ typeKey, typeName, ctx, onSaved }: { typeKey: string; typeName: string; ctx: ColumnsPanelContext; onSaved: () => void }) {
  const [state, action, pending] = useActionState<BuilderState, FormData>(saveChangeSet, {});
  useEffect(() => { if (state.applied) onSaved(); }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  const [picked, setPicked] = useState(ctx.allowedParents);
  const next = [...picked].sort();
  const changed = JSON.stringify(next) !== JSON.stringify([...ctx.allowedParents].sort());
  return (
    <details className="sx-cols-group sx-cols-parents" open={ctx.allowedParents.length > 0 || undefined}>
      <summary className="sx-cols-h">Sub-records</summary>
      <form action={action} className="sx-cols-parents-form" aria-label="Sub-records">
        <p className="sx-panel-note">A {typeName.toLowerCase()} can sit under a record of these types (up to four levels deep); add one from that record&apos;s card.</p>
        <div className="sx-cols-checks">
          {ctx.targets.map((t) => (
            <label key={t.key} className="sx-check-row"><input type="checkbox" className="sx-check" checked={picked.includes(t.key)}
              onChange={() => setPicked(picked.includes(t.key) ? picked.filter((k) => k !== t.key) : [...picked, t.key])} />{t.name}</label>
          ))}
        </div>
        <input type="hidden" name="ops" value={JSON.stringify(changed ? [{ op: "update_object_type", key: typeKey, set: { allowedParents: next } }] : [])} />
        <input type="hidden" name="summary" value={`Change what a ${typeName} can sit under`} />
        {state.error && <Alert tone="danger" size="sm" live="assertive">{state.error}</Alert>}
        <div className="sx-settings-foot">
          {state.notice && !state.applied && <span role="status" className="wl-muted">{state.notice}</span>}
          <button type="submit" className="fx-btn fx-btn-sm" disabled={pending || !changed}>Save</button>
        </div>
      </form>
    </details>
  );
}
