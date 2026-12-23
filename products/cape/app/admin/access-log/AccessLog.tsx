"use client";
import { useState } from "react";
import AdminPage from "../AdminPage";
import { SETTINGS_PAGE_NAMES } from "@codefox/shared/access";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { ActivityLog } from "@/packages/brand/react/ActivityLog";
import { Icon } from "@/packages/brand/react/icons";
import { errorMessage, Loading, useResource } from "../ui";
import { LoadFailed } from "../../components/States";
import { zoneName } from "../../worklist/due-words";
import styles from "../Admin.module.css";
type Entry = { id: string; at: string; userName: string; action: string; label: string; subject: string; ip: string | null };
function ActionMark({ action, label }: { action: string; label: string }) {
  const family = action.startsWith("recording.") ? "listen" : action.startsWith("admin.") ? "admin" : action.startsWith("lead.") ? "lead" : action.startsWith("call.") ? "view" : "other";
  const glyph = ({ listen: "play", admin: "settings", lead: "users", view: "eye", other: "activity" } as const)[family];
  return <span className={styles.logAction} data-family={family}><Icon name={glyph} size={14} />{label}</span>;
}
const PAGE = 50;

/** Newest first, 50 to a page; the API pages by cursor and has no person or date filter, so neither is offered here. */
export default function AccessLog() {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const before = cursors[cursors.length - 1];
  const resource = useResource<{ entries: Entry[]; next: string | null; zone: string }>(`/api/admin/access-log?${before ? `before=${encodeURIComponent(before)}&` : ""}limit=${PAGE}`);
  const head = { title: SETTINGS_PAGE_NAMES.activity, description: "Who played a recording, opened a call or its transcript, or changed a setting. Newest first. Nobody can edit or delete it." };
  if (!resource.data) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  const { entries, zone } = resource.data;
  const page = cursors.length;
  const pager = <div className={styles.pager}>
    <button className="fx-btn fx-btn-sm" disabled={page === 1 || resource.loading} onClick={() => setCursors(current => current.slice(0, -1))}>Newer</button>
    <span className={styles.muted} role="status">{entries.length ? `Showing ${(page - 1) * PAGE + 1} to ${(page - 1) * PAGE + entries.length}` : `Page ${page}`}{resource.loading ? " · Loading…" : ""}</span>
    <button className="fx-btn fx-btn-sm" disabled={!resource.data.next || resource.loading} onClick={() => setCursors(current => [...current, resource.data!.next])}>Older</button></div>;
  return <AdminPage {...head}>
    {!!resource.error && <LoadFailed message={errorMessage(resource.error)} onRetry={resource.refresh} />}
    <SettingsSection title="Everything opened or changed" description={`Times are in ${zone}, your call centre’s time zone.`}>
      <ActivityLog embedded caption={`Activity log, page ${page}`} switchKey="cape.access-log.view" aria-busy={resource.loading}
        timeZone={zone} zone={false} headings={{ what: "What they did", when: `When (${zoneName(zone)})` }}
        columns={[{ label: "From (IP address)" }]}
        entries={entries.map(entry => ({ id: entry.id, at: entry.at, who: { name: entry.userName }, what: <ActionMark action={entry.action} label={entry.label} />,
          detail: <span className={styles.mono}>{entry.subject}</span>, cells: [<span key="ip" className={styles.mono}>{entry.ip || "Not recorded"}</span>] }))}
        empty={{ title: "Nothing yet.", headingLevel: 3, hint: "Each time someone plays a recording, opens a call or changes a setting, it is written here." }}
        pagination={entries.length || page > 1 ? pager : undefined} />
    </SettingsSection>
  </AdminPage>;
}
