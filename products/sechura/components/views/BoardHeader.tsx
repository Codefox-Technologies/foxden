"use client";

import { attempt } from "@/lib/ui/attempt";
import { BoardPresence } from "@/components/live/Presence";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Activity, Archive, ClipboardList, Trash2, Columns3, Copy, Download, FileSpreadsheet, Paperclip, Globe, Info, LayoutTemplate, Lock, MoreHorizontal, Pencil, Plus, Settings2, Star, Upload, UserPlus, Workflow, Zap } from "lucide-react";
import type { BoardPageData } from "@/lib/ui/board-data";
import type { BoardProject } from "@/lib/core/projects/projects";
import { PhaseBand, ProjectLine } from "./ProjectHead";
import { faceOf } from "@/lib/ui/board-look";
import { BoardFacePicker } from "@/components/shell/BoardFacePicker";
import { MoveToFolderDialog } from "@/components/shell/RailFolders";
import { usePreference } from "@/components/shell/preferences";
import { prefKey } from "@/lib/core/preferences/keys";
import { useFolders } from "@/components/shell/WorkspaceContext";
import { FolderInput } from "lucide-react";
import { AvatarStack } from "@/packages/brand/react/Avatar";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { MenuItem } from "@/packages/brand/react/Popover";
import { LazyMenu, LazyPopover } from "./configure/Lazy";
import { ICON_SM } from "@/components/ui/icons";
import { BoardTile } from "@/components/shell/BoardTile";
import { boardHref, toggleFavourite, useFavourites } from "@/components/shell/favourites";
import { boardAutomationsAction, type BoardAutomation } from "@/app/(work)/frame-actions";
import { useConfigure, verb } from "./configure/useConfigure";
import { InlineActions, InlineError, inlineResult, useInlineEdit } from "@/components/ui/inline-edit";

const BoardActivity = dynamic(() => import("@/components/activity/BoardActivity").then((m) => m.BoardActivity), { ssr: false });
const BoardTrash = dynamic(() => import("@/components/activity/BoardTrash").then((m) => m.BoardTrash), { ssr: false });
const BoardFiles = dynamic(() => import("@/components/files/BoardFiles").then((m) => m.BoardFiles), { ssr: false });
const BoardForms = dynamic(() => import("./BoardForms").then((m) => m.BoardForms), { ssr: false });
const BoardSettings = dynamic(() => import("./configure/BoardSettings").then((m) => m.BoardSettings), { ssr: false });
const DuplicateBoard = dynamic(() => import("@/components/views/table/DuplicateBoard").then((m) => m.DuplicateBoard), { ssr: false });
const SaveAsTemplate = dynamic(() => import("@/components/templates/SaveAsTemplate").then((m) => m.SaveAsTemplate), { ssr: false });
const AutomateRecipes = dynamic(() => import("./AutomateRecipes").then((m) => m.AutomateRecipes), { ssr: false });

/** `verb` says whether a change is applied (the owner's or an admin's) or proposed (anyone else's). */
export function BoardHeader({ data, project, onOpen, onColumns, onImport, onExport, exporting }: {
  data: BoardPageData;
  project: BoardProject;
  onOpen: (id: string) => void;
  /** The Columns drawer (add, edit, hide, reorder); absent when the viewer can't save views. */
  onColumns?: () => void;
  /** Import CSV/XLSX; absent when the viewer can't write records. */
  onImport?: () => void;
  /** Export the view on screen; absent when the viewer may not export. */
  onExport?: (format: "csv" | "xlsx") => void;
  exporting?: boolean;
}) {
  const { board, defs } = data;
  const { change, instant, canPropose } = useConfigure();
  const confirm = useConfirm();
  const router = useRouter();
  const description = data.config.description ?? "";
  const [showDesc, setShowDesc] = useState(!!description);
  const [settings, setSettings] = useState<false | "board" | "portal" | "people">(false);
  const [duplicating, setDuplicating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [panel, setPanel] = useState<"files" | "trash" | "activity" | "forms">();
  const [moving, setMoving] = useState(false);
  const folders = useFolders();
  const phasesKey = prefKey("phases_hidden", board.key);
  const [phasesHidden, setPhasesHidden] = usePreference<boolean>(phasesKey, data.prefs[phasesKey] as boolean | undefined, { fallback: false });
  const face = faceOf(board, defs.name);
  const favourites = useFavourites();
  const href = boardHref(board.key);
  const starred = favourites.includes(href);
  // A refusal comes back to the box (quiet), and an applied change still toasts with its Undo.
  const title = useInlineEdit({
    value: board.name, version: data, required: true, emptyMessage: "A board needs a name. Type one, or press Escape.",
    onSave: async (n) => inlineResult(await change([{ op: "update_board", key: board.key, set: { name: n } }], { summary: `Renamed the board to ${n}`, quiet: true })),
  });
  const desc = useInlineEdit({
    value: description, version: data, multiline: true,
    onSave: async (d) => inlineResult(await change([{ op: "update_board", key: board.key, set: { description: d || null } }],
      { summary: d ? "Changed the board's description" : "Removed the board's description", quiet: true })),
  });
  const info = useRef<HTMLButtonElement>(null);
  const titleBtn = useRef<HTMLButtonElement | null>(null);
  const editDescription = () => { setShowDesc(true); desc.start(info.current); };
  const hasDesc = !!desc.shown;
  const archive = async () => {
    if (!(await confirm({
      title: `${instant.board ? "Archive" : "Propose archiving"} ${board.name}?`,
      message: "It leaves the sidebar, Home and search for everyone, automations stop running on it, and clients and public links no longer open it. Nothing is deleted: restore it in Settings, Workspace.",
      confirmLabel: instant.board ? "Archive board" : "Send for approval", tone: "danger",
    }))) return;
    const r = await change([{ op: "archive_board", key: board.key }], { summary: `Archived ${board.name}` });
    if (r.status === "applied") router.push("/");
  };

  useEffect(() => {
    if (settings !== "people") return;
    const t = setTimeout(() => {
      document.getElementById("mem-h")?.scrollIntoView({ block: "start" });
      document.querySelector<HTMLElement>(".sx-member-add button, .sx-member-add [role='combobox']")?.focus();
    }, 80);
    return () => clearTimeout(t);
  }, [settings]);

  const people = [{ name: data.config.ownerName }, ...data.config.members.map((m) => ({ name: m.name }))];

  return (
    <header className="sx-bh" data-colour={face.colour}>
      <div className="sx-bh-line">
        {canPropose ? (
          <BoardFacePicker face={face} look={board.look ?? null} label={instant.board ? "Change the board's colour and icon" : "Propose a colour and icon for the board"}
            onPick={(look, summary) => void change([{ op: "update_board", key: board.key, set: { look } }], { summary })} />
        ) : <BoardTile colour={face.colour} icon={face.icon} size="lg" />}
        <div className="sx-bh-name">
          {title.editing ? (
            <span className="sx-inline sx-bh-title-edit">
              <input className="sx-bh-title sx-bh-title-input" aria-label="Board name" maxLength={200} size={Math.max(8, title.draft.length + 1)} {...title.field} />
              <InlineError edit={title} />
            </span>
          ) : canPropose ? (
            <h1 className="sx-bh-title"><button type="button" className="sx-bh-title-btn" data-flash={title.flash || undefined}
              ref={(el) => { titleBtn.current = el; title.homeRef(el); }} title={`${title.shown} (${instant.board ? "click to rename" : "click to propose a new name"})`}
              onClick={() => title.start()}>{title.shown}</button></h1>
          ) : <h1 className="sx-bh-title" title={board.name}>{board.name}</h1>}
          <button type="button" className="sx-bh-icon sx-bh-star" aria-pressed={starred} aria-label={starred ? "Remove from favourites" : "Add to favourites"}
            title={starred ? "Remove from favourites" : "Add to favourites"} onClick={() => toggleFavourite(href)}>
            <Star size={20} strokeWidth={1.75} aria-hidden />
          </button>
          {(hasDesc || canPropose) && (
            // While the box is open, a press here doesn't take focus from it: it saves (or closes) the box.
            <button ref={info} type="button" className="sx-bh-icon" aria-expanded={desc.editing || (showDesc && hasDesc)} aria-controls={showDesc || desc.editing ? "board-desc" : undefined}
              aria-label={desc.editing ? "Save the description" : !hasDesc ? "Add a description" : showDesc ? "Hide the description" : "Show the description"}
              title={desc.editing ? "Save the description" : !hasDesc ? "Add a description" : showDesc ? "Hide the description" : "Show the description"}
              onMouseDown={(e) => { if (desc.editing) e.preventDefault(); }}
              onClick={() => (desc.editing ? desc.save() : hasDesc ? setShowDesc((s) => !s) : editDescription())}>
              <Info size={20} strokeWidth={1.75} aria-hidden />
            </button>
          )}
          <BoardPresence board={board.id} view={data.view.id} />
          {board.visibility === "private" && <span className="sx-bh-badge" title="Only people added to this board see it"><Lock size={12} strokeWidth={2} aria-hidden />Private</span>}
        </div>

        <div className="sx-bh-actions">
          <button type="button" className="sx-bh-people" onClick={() => setSettings(canPropose ? "people" : "board")} aria-label={`People on this board: ${people.map((p) => p.name).join(", ")}`}
            disabled={!canPropose}>
            <AvatarStack people={people} max={4} size="sm" />
          </button>
          {canPropose && (
            <button type="button" className="fx-btn fx-btn-sm sx-bh-invite" onClick={() => setSettings("people")}>
              <UserPlus {...ICON_SM} aria-hidden />Invite
            </button>
          )}
          <Automate boardKey={board.key} typeKey={defs.key} canCreate={canPropose} />
          {/* Lazy: a closed menu is a plain button, so the board's first paint carries no menu machinery. */}
          <LazyMenu className="sx-bh-icon sx-bh-more" label="Board options" title="Board options" align="end" panelClass="sx-bh-menu"
            icon={<MoreHorizontal size={20} strokeWidth={1.75} aria-hidden />}>
              {canPropose && <>
                <MenuItem onSelect={() => title.start(titleBtn.current)}><span className="fx-menu-icon"><Pencil {...ICON_SM} /></span>{verb(instant.board, "Rename board")}</MenuItem>
                <MenuItem onSelect={editDescription}><span className="fx-menu-icon"><Pencil {...ICON_SM} /></span>{verb(instant.board, hasDesc ? "Edit description" : "Add description")}</MenuItem>
                <MenuItem className="sx-phone-only" onSelect={() => setSettings("people")}><span className="fx-menu-icon"><UserPlus {...ICON_SM} /></span>Invite people</MenuItem>
                <MenuItem onSelect={() => setSettings("board")}><span className="fx-menu-icon"><Settings2 {...ICON_SM} /></span>Board settings and permissions</MenuItem>
                <MenuItem onSelect={() => setSettings("portal")}><span className="fx-menu-icon"><Globe {...ICON_SM} /></span>Client portal…</MenuItem>
                {folders.length > 0 && <MenuItem onSelect={() => setMoving(true)}><span className="fx-menu-icon"><FolderInput {...ICON_SM} /></span>{verb(instant.board, "Move to folder")}…</MenuItem>}
              </>}
              <MenuItem onSelect={() => setPanel("activity")}><span className="fx-menu-icon"><Activity {...ICON_SM} /></span>Board activity</MenuItem>
              <MenuItem onSelect={() => setPanel("trash")}><span className="fx-menu-icon"><Trash2 {...ICON_SM} /></span>Trash</MenuItem>
              <MenuItem onSelect={() => setPanel("files")}><span className="fx-menu-icon"><Paperclip {...ICON_SM} /></span>Board files</MenuItem>
              {data.pampasLinked && <MenuItem onSelect={() => setPanel("forms")}><span className="fx-menu-icon"><ClipboardList {...ICON_SM} /></span>Forms</MenuItem>}
              {onColumns && <MenuItem onSelect={onColumns}><span className="fx-menu-icon"><Columns3 {...ICON_SM} /></span>Manage columns</MenuItem>}
              {(onImport || onExport) && <hr className="fx-menu-sep" />}
              {onImport && <MenuItem onSelect={onImport}><span className="fx-menu-icon"><Upload {...ICON_SM} /></span>Import CSV/XLSX…</MenuItem>}
              {onExport && <>
                <MenuItem disabled={exporting} onSelect={() => onExport("csv")}><span className="fx-menu-icon"><Download {...ICON_SM} /></span>{exporting ? "Exporting…" : "Export view as CSV"}</MenuItem>
                <MenuItem disabled={exporting} onSelect={() => onExport("xlsx")}><span className="fx-menu-icon"><FileSpreadsheet {...ICON_SM} /></span>Export view as Excel</MenuItem>
              </>}
              <hr className="fx-menu-sep" />
              {canPropose && <MenuItem onSelect={() => setDuplicating(true)}><span className="fx-menu-icon"><Copy {...ICON_SM} /></span>Duplicate board…</MenuItem>}
              {instant.board && <MenuItem onSelect={() => setSaving(true)}><span className="fx-menu-icon"><LayoutTemplate {...ICON_SM} /></span>Save as template…</MenuItem>}
              <MenuItem asChild><Link href="/automations"><span className="fx-menu-icon"><Workflow {...ICON_SM} /></span>Automations</Link></MenuItem>
              {canPropose && <><hr className="fx-menu-sep" /><MenuItem tone="danger" onSelect={() => void archive()}><span className="fx-menu-icon"><Archive {...ICON_SM} /></span>{verb(instant.board, "Archive board")}…</MenuItem></>}
          </LazyMenu>
        </div>
      </div>
      <ProjectLine project={project} onShowPhases={phasesHidden ? () => setPhasesHidden(false) : undefined} />

      {desc.editing ? (
        <div id="board-desc" className="sx-inline sx-bh-desc-box" {...desc.wrap}>
          <textarea className="sx-bh-desc sx-bh-desc-input" aria-label="Board description" rows={2} maxLength={2000}
            placeholder="What this board is for, in a line or two" {...desc.field} />
          <InlineError edit={desc} />
          <InlineActions edit={desc} saveLabel={instant.board ? "Save" : "Propose"} />
        </div>
      ) : showDesc && hasDesc ? (
        canPropose ? <button id="board-desc" ref={desc.homeRef} type="button" className="sx-bh-desc sx-bh-desc-edit" data-flash={desc.flash || undefined}
          title={`${desc.shown}\n\n(click to edit)`} onClick={() => desc.start()}><span className="sx-bh-desc-text">{desc.shown}</span></button>
          : <p id="board-desc" className="sx-bh-desc" title={desc.shown}><span className="sx-bh-desc-text">{desc.shown}</span></p>
      ) : null}
      {!phasesHidden && <PhaseBand project={project} onHide={() => setPhasesHidden(true)} />}

      {panel === "files" && <BoardFiles board={board.key} onOpen={onOpen} onClose={() => setPanel(undefined)} />}
      {panel === "activity" && <BoardActivity data={data} onOpen={onOpen} onClose={() => setPanel(undefined)} />}
      {panel === "trash" && <BoardTrash board={board.key} onOpen={onOpen} onClose={() => setPanel(undefined)} />}
      {panel === "forms" && <BoardForms board={board.key} boardName={board.name} canCreate={data.canCreate} onClose={() => setPanel(undefined)} />}
      {settings && <BoardSettings data={data} onClose={() => setSettings(false)} focus={settings === "portal" ? "portal" : undefined} />}
      {duplicating && <DuplicateBoard board={board} onClose={() => setDuplicating(false)} />}
      {saving && <SaveAsTemplate board={board} description={data.config.description} onClose={() => setSaving(false)} />}
      {moving && <MoveToFolderDialog board={{ key: board.key, name: board.name, folderId: board.folderId ?? null }} folders={folders} onClose={() => setMoving(false)} />}
    </header>
  );
}

function Automate({ boardKey, typeKey, canCreate }: { boardKey: string; typeKey: string; canCreate: boolean }) {
  const [list, setList] = useState<{ items: BoardAutomation[]; typeKey: string } | null>(null);
  // Read once the page is idle, after the board has painted.
  useEffect(() => {
    let live = true;
    const load = () => void attempt(boardAutomationsAction(boardKey)).then((r) => { if (live && r.ok && r.data) setList(r.data); });
    const idle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(load, { timeout: 2000 }) : window.setTimeout(load, 300);
    return () => { live = false; if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle); else window.clearTimeout(idle); };
  }, [boardKey]);
  const n = list?.items.length ?? 0;
  return (
    <LazyPopover className="fx-btn fx-btn-ghost fx-btn-sm sx-bh-automate" label={list ? `Automate, ${n} automation${n === 1 ? "" : "s"}` : "Automate"}
      panelLabel="This board's automations" panelClass="sx-bauto-panel" align="end"
      trigger={<><Zap {...ICON_SM} aria-hidden />Automate{list && n > 0 ? <span className="sx-count">{n}</span> : null}</>}>
        <p className="sx-panel-title">Automations on this board</p>
        {!list ? <p className="sx-bauto-none">Loading…</p> : list.items.length === 0 ? (
          <p className="sx-bauto-none">Nothing runs on this board yet.</p>
        ) : (
          <ul className="sx-bauto-list">
            {list.items.map((a) => (
              <li key={a.key}>
                <Link href={`/automations/${a.key}`} className="sx-bauto-row">
                  <Zap {...ICON_SM} aria-hidden className="sx-bauto-icon" />
                  <span className="sx-bauto-name">{a.name}</span>
                  <span className="sx-bauto-state" data-state={a.state}>{a.state === "live" ? "Live" : "Not started"}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {canCreate && <AutomateRecipes typeKey={list?.typeKey ?? typeKey} />}
        <div className="sx-bauto-foot">
          {canCreate && <Link className="fx-btn fx-btn-ghost fx-btn-sm" href={`/automations/new${list?.typeKey ? `?type=${encodeURIComponent(list.typeKey)}` : ""}`}><Plus {...ICON_SM} aria-hidden />Start from scratch</Link>}
          <Link className="fx-btn fx-btn-ghost fx-btn-sm" href="/automations">All automations</Link>
        </div>
    </LazyPopover>
  );
}
