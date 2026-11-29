"use client";
import { useState } from "react";
import AdminPage from "../AdminPage";
import { Table, THead, TBody, Tr, Th, Td } from "@/packages/brand/react/Table";
import { Icon } from "@/packages/brand/react/icons";
import { errorMessage, Loading, useResource } from "../ui";
import { EmptyState, LoadFailed } from "../../components/States";
import { Readout } from "../Instruments";
import { zoneName } from "../../worklist/due-words";
import styles from "../Admin.module.css";
type Entry = { id: string; at: string; userName: string; action: string; label: string; subject: string; ip: string | null };
/** The action's family as a mark: listening, looking, a lead acting on the team, an admin changing settings. The words
 * lead (the stored key used to be the text); the key stays one hover away for whoever is tracing an act. */
function ActionMark({ action, label }: { action: string; label: string }) {
  const family = action.startsWith("recording.") ? "listen" : action.startsWith("admin.") ? "admin" : action.startsWith("lead.") ? "lead" : action.startsWith("call.") ? "view" : "other";
  const glyph = ({ listen: "play", admin: "settings", lead: "users", view: "eye", other: "activity" } as const)[family];
  return <span className={styles.logAction} data-family={family} title={action}><Icon name={glyph} size={14} />{label}</span>;
}
export default function AccessLog() {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const before = cursors[cursors.length - 1];
  const resource = useResource<{ entries: Entry[]; next: string | null; zone: string }>(`/api/admin/access-log?${before ? `before=${encodeURIComponent(before)}&` : ""}limit=50`);
  const head = { title: "Activity log", description: "Every recording play, call-detail view and manager or team-lead change, newest first.",
    scope: resource.data && <Readout value={resource.data.entries.length} label="events on this page" detail={`page ${cursors.length}, newest first`} /> };
  if (!resource.data) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  const zone = resource.data.zone;
  const short = zoneName(zone);
  // A page that failed to turn: what went wrong and Try again, over the page still shown.
  const pager = <div className={styles.pager}><button className="fx-btn fx-btn-sm" disabled={cursors.length === 1 || resource.loading || !!resource.error} onClick={() => setCursors(current => current.slice(0, -1))}>Newer</button><span className={styles.mono} role="status">Page {cursors.length}{resource.loading ? " · Loading…" : ""}</span><button className="fx-btn fx-btn-sm" disabled={!resource.data.next || resource.loading || !!resource.error} onClick={() => setCursors(current => [...current, resource.data!.next])}>Older</button></div>;
  return <AdminPage {...head}>{!!resource.error && <LoadFailed message={errorMessage(resource.error)} onRetry={resource.refresh} />}
    {!resource.data.entries.length ? <><EmptyState title="No access events." />{pager}</> : <Table stack caption={`Access log · Page ${cursors.length}`} aria-busy={resource.loading} footer={pager}>
      <THead><Tr><Th title={`Times in ${zone}, the centre’s time zone`}>When ({short})</Th>{["Who", "Action", "Subject", "IP"].map(label => <Th key={label}>{label}</Th>)}</Tr></THead>
      <TBody>{resource.data.entries.map(entry => <Tr key={entry.id}>
        <Td><time className={styles.logWhen} dateTime={entry.at}><b>{new Date(entry.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: zone })}</b> {new Date(entry.at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: zone })}</time></Td>
        <Td>{entry.userName}</Td><Td><ActionMark action={entry.action} label={entry.label} /></Td><Td className={styles.mono}>{entry.subject}</Td><Td className={styles.mono}>{entry.ip || "Not recorded"}</Td>
      </Tr>)}</TBody></Table>}
  </AdminPage>;
}
