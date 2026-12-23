"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { UserMinus, Workflow } from "lucide-react";
import type { BoardPageData } from "@/lib/ui/board-data";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Avatar } from "@/packages/brand/react/Avatar";
import { personOptions, Who } from "@/components/people/Who";
import { Select } from "@/components/ui/Select";
import { ICON_SM } from "@/components/ui/icons";
import { usePeopleInAdmin } from "@/components/shell/WorkspaceContext";
import { notListed } from "@/lib/people/copy";
import { BoardOwner } from "./BoardOwner";
import { useConfigure } from "./useConfigure";
import { PortalSection } from "./PortalSection";

/**
 * Visibility, presets and membership are the owner's alone; name and description are the owner's or an
 * admin's. The change-set path decides, and an admin's edit here becomes a proposal for the owner.
 */
const VISIBILITY = [
  { id: "org", label: "Everyone in the workspace" },
  { id: "admins", label: "Managers and people added" },
  { id: "private", label: "Only people added (private)" },
];
const PRESETS = [
  { id: "edit_all", label: "Edit everything" },
  { id: "edit_content", label: "Edit content" },
  { id: "edit_assigned", label: "Edit what's assigned to them" },
  { id: "view_comment", label: "View and comment" },
];

export function BoardSettings({ data, onClose, focus }: { data: BoardPageData; onClose: () => void; focus?: "portal" }) {
  const { board } = data;
  const { change, instant } = useConfigure();
  const inAdmin = usePeopleInAdmin();
  const [name, setName] = useState(board.name);
  const [desc, setDesc] = useState(data.config.description ?? "");
  const [adding, setAdding] = useState("");
  const [error, setError] = useState<string | null>(null);
  const members = data.config.members;
  const run = async (ops: Array<Record<string, unknown>>, summary: string) => {
    setError(null);
    const out = await change(ops, { summary, quiet: true });
    if (out.status === "error") setError(out.error ?? "That didn't go through.");
  };
  const ownerOnly = "Changes to who can see the board, and who is on it, are its owner's to make; anyone else's are sent to them.";
  useEffect(() => {
    if (focus !== "portal") return;
    const t = setTimeout(() => document.getElementById("client-portal")?.scrollIntoView({ block: "start" }), 50);
    return () => clearTimeout(t);
  }, [focus]);

  return (
    <Dialog open onClose={onClose}>
      <DialogContent variant="drawer" side="right" size="md" className="sx-board-settings" aria-label="Board settings">
        <DrawerHeader title="Board settings" subtitle={board.name} />
        <form className="sx-settings-form" onSubmit={(e) => {
          e.preventDefault();
          const set: Record<string, unknown> = {};
          if (name.trim() && name.trim() !== board.name) set.name = name.trim();
          if ((desc.trim() || null) !== (data.config.description ?? null)) set.description = desc.trim() || null;
          if (Object.keys(set).length) void run([{ op: "update_board", key: board.key, set }], "Changed the board's name and description");
        }}>
          <label className="sx-field-label">Name<input className="fx-input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></label>
          <label className="sx-field-label">Description<textarea className="fx-input" rows={3} maxLength={2000} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What this board is for" /></label>
          <div className="sx-settings-foot"><button type="submit" className="fx-btn fx-btn-primary fx-btn-sm">{instant.board ? "Save" : "Propose"}</button></div>
        </form>

        <section className="sx-settings-block" aria-labelledby="perm-h">
          <h3 id="perm-h" className="sx-settings-h">Permissions</h3>
          <p className="sx-panel-note">{ownerOnly}</p>
          <div className="sx-field-label">Who can see it
            <Select label="Who can see it" value={board.visibility} options={VISIBILITY}
              onChange={(v) => v !== board.visibility && void run([{ op: "update_board", key: board.key, set: { visibility: v } }], "Changed who can see the board")} />
          </div>
          <div className="sx-field-label">What members may do
            <Select label="What members may do" value={board.editPreset} options={PRESETS}
              onChange={(v) => v !== board.editPreset && void run([{ op: "update_board", key: board.key, set: { editPreset: v } }], "Changed what members may do")} />
          </div>
        </section>

        <section className="sx-settings-block" aria-labelledby="mem-h">
          <h3 id="mem-h" className="sx-settings-h">People on this board</h3>
          <ul className="sx-members">
            <li className="sx-member"><Avatar name={data.config.ownerName} size="sm" /><span className="sx-member-name">{data.config.ownerName}</span><span className="sx-member-role">Owner</span></li>
            {members.map((m) => (
              <li key={m.id} className="sx-member">
                {data.people.find((p) => p.id === m.id)?.kind === "agent"
                  ? <span className="sx-member-name"><Who name={m.name} agent size="sm" /></span>
                  : <><Avatar name={m.name} size="sm" /><span className="sx-member-name">{m.name}</span></>}
                <Select label={`What ${m.name} may do`} value={m.preset} options={PRESETS}
                  onChange={(v) => v !== m.preset && void run([{ op: "set_board_member", board: board.key, principal: m.id, preset: v }], `Changed ${m.name}'s access`)} />
                <button type="button" className="sx-icon-btn sx-icon-btn-xs" aria-label={`Remove ${m.name}`} onClick={() => void run([{ op: "remove_board_member", board: board.key, principal: m.id }], `Removed ${m.name} from the board`)}>
                  <UserMinus {...ICON_SM} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <div className="sx-member-add">
            <Select label="Add a person or agent" value={adding} placeholder="Add a person or agent…"
              options={personOptions(data.people.filter((p) => p.id !== board.ownerId && !members.some((m) => m.id === p.id)))}
              onChange={(id) => { setAdding(""); const p = data.people.find((x) => x.id === id); if (p) void run([{ op: "set_board_member", board: board.key, principal: p.id, preset: "edit_content" }], `Added ${p.name} to the board`); }} />
          </div>
          <p className="sx-panel-note">{notListed(inAdmin)}</p>
          {board.ownerId === data.me && <BoardOwner mine board={board} people={data.people} />}
          {board.visibility === "private" && (
            <p className="sx-panel-note">An agent reads a private board only as a member you add here. Managers set its keys and webhook, so adding one lets them see what it sees.</p>
          )}
        </section>

        <PortalSection data={data} />

        <section className="sx-settings-block" aria-labelledby="auto-h">
          <h3 id="auto-h" className="sx-settings-h">Automations</h3>
          <Link className="fx-btn fx-btn-sm" href="/automations"><Workflow {...ICON_SM} aria-hidden />Open automations</Link>
        </section>
        {error && <p className="sx-labels-error" role="alert">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
