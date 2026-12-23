"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Button, buttonClass, Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Checkbox } from "@/packages/brand/react/Choice";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Figure, FiguresBand } from "@/packages/brand/react/Figures";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { Segmented } from "@/packages/brand/react/Filter";
import { Table, THead, TBody, Tr, Th, Td, TableEmpty, IdentCell } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import { Page } from "../components/Page";
import { NotFoundState } from "../components/States";
import { ApiError, Loading, request, toastFailure, useResource } from "../admin/ui";
import OutboundOff from "./OutboundOff";
import { UploadDialog } from "./UploadList";
import { ROW_REASON_NAMES, ROW_REASON_WORDS, type ListDetail, type ListPurpose, type ListsResponse, type ListState, type ListSummary, type ReportPage, type RowReason } from "@/lib/lists/types";
import styles from "../admin/Admin.module.css";
import own from "./Lists.module.css";

export const API = "/api/admin/lists";
const BACK = { href: "/outreach", label: "Call lists" };
export const count = (n: number) => new Intl.NumberFormat("en-GB").format(n);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
export const megabytes = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
const TRANSIENT: ListState[] = ["uploaded", "queued", "processing"];
const STATE: Record<ListState, { words: string; tone: "success" | "warning" | "danger" | "quiet" | "info" }> = {
  uploaded: { words: "Reading the file", tone: "info" }, mapping: { words: "Columns not matched", tone: "warning" }, queued: { words: "Waiting to be checked", tone: "info" },
  processing: { words: "Checking", tone: "info" }, ready: { words: "Ready to call", tone: "success" }, failed: { words: "Couldn’t be read", tone: "danger" }, archived: { words: "Archived", tone: "quiet" },
};
const REASON = (r: RowReason): [short: string, long: string] => [ROW_REASON_NAMES[r], ROW_REASON_WORDS[r]];
export const PURPOSES: { value: ListPurpose; label: string; description: string }[] = [
  { value: "reply", label: "Calling someone back", description: "People who rang you in the last 30 days." },
  { value: "service", label: "Calls to existing customers", description: "Customers, or people who rang you in the last 90 days, about what they already have." },
  { value: "sales", label: "Sales calls", description: "Selling something new. Only to people who can be called for sales, in your home country and in the legal hours." },
];
export const purposeWords = (p: ListPurpose | null) => PURPOSES.find(x => x.value === p)?.label ?? "Not chosen yet";

function stateWords(list: ListSummary) {
  if (list.state === "processing") return list.rows.total === null ? `Checking ${count(list.rows.done)} rows` : `Checking ${count(list.rows.done)} of ${count(list.rows.total)} rows`;
  return STATE[list.state].words;
}
const StateChip = ({ list }: { list: ListSummary }) => <Chip tone={STATE[list.state].tone} size="sm" data-state={list.state}>{stateWords(list)}</Chip>;

export function useLists() {
  const [poll, setPoll] = useState(0);
  const resource = useResource<ListsResponse & { outboundOn?: boolean }>(API, poll);
  const busy = !!resource.data?.lists.some(l => TRANSIENT.includes(l.state));
  useEffect(() => { setPoll(busy ? 2000 : 0); }, [busy]);
  return { resource, watch: () => setPoll(2000) };
}
type Lists = ReturnType<typeof useLists>;

export function useUpload({ resource, watch }: Lists) {
  const router = useRouter();
  const [upload, setUpload] = useState<{ listId?: string; key: number } | null>(null);
  const start = (listId?: string) => setUpload({ listId, key: Date.now() });
  const dialog = upload && resource.data && <UploadDialog key={upload.key} listId={upload.listId} catalog={resource.data} onClose={() => setUpload(null)}
    onChanged={list => { resource.setData(current => current ? { ...current, lists: current.lists.some(l => l.id === list.id) ? current.lists.map(l => l.id === list.id ? list : l) : [list, ...current.lists] } : current); watch(); }}
    onOpen={id => { setUpload(null); router.push(listHref(id)); }} />;
  return { start, dialog, button: <Button variant="primary" disabled={!resource.data} onClick={() => start()} leading={<Icon name="upload" />}>Upload a list</Button> };
}
export const listHref = (id: string) => `/outreach?list=${encodeURIComponent(id)}`;

export function ListsTable({ lists: { resource }, onMatch, next }: { lists: Lists; onMatch: (id: string) => void; next: (id: string) => ReactNode }) {
  const router = useRouter();
  const [archivedShown, setArchivedShown] = useState(false);
  const data = resource.data;
  if (!data) return <Loading resource={resource} />;
  const archived = data.lists.filter(l => l.state === "archived").length;
  const rows = data.lists.filter(l => archivedShown || l.state !== "archived");
  const open = (id: string) => router.push(listHref(id));
  return <Table stack caption="Call lists" toolbar={archived > 0 && <ToolbarBand label="Filter the lists">
      <Checkbox size="sm" label={`Show archived (${archived})`} checked={archivedShown} onChange={e => setArchivedShown(e.target.checked)} />
    </ToolbarBand>}>
    <THead><Tr><Th>List</Th><Th>State</Th><Th numeric>People left</Th><Th numeric>Problems</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
    <TBody>{!rows.length ? <TableEmpty columns={5} bare filtered={archived > 0} title={archived ? "Every list is archived." : "No call lists yet."}
        hint={archived ? undefined : "Upload a spreadsheet of people to call. Every row is checked, then your team works through it here."}
        action={archived ? <Button size="sm" onClick={() => setArchivedShown(true)}>Show archived</Button> : undefined} />
      : rows.map(list => <Tr key={list.id} onOpen={() => open(list.id)} data-state={list.state}>
        <Td><IdentCell title={list.name} sub={`${purposeWords(list.purpose)} · added ${day(list.createdAt)} by ${list.createdBy}`} /></Td>
        <Td><StateChip list={list} /></Td>
        <Td numeric>{list.state === "ready" && list.remaining !== null ? count(list.remaining) : "–"}</Td>
        <Td numeric>{["processing", "ready", "archived"].includes(list.state) ? count(list.rows.rejected) : "–"}</Td>
        <Td align="end"><span className={own.actions}>{next(list.id)}<RowActions label={`Actions for ${list.name}`} actions={[
          { label: "Open", run: () => open(list.id) },
          ...(list.state === "mapping" ? [{ label: "Match columns", run: () => onMatch(list.id) }] : []),
          ...(list.state !== "processing" && list.state !== "archived" ? [{ label: "Archive", tone: "danger" as const, run: () => archive(list, () => resource.refresh()), confirm: ARCHIVE_CONFIRM(list) }] : []),
        ]} /></span></Td>
      </Tr>)}</TBody>
  </Table>;
}

const ARCHIVE_CONFIRM = (list: { name: string }) => ({ title: `Archive “${list.name}”?`, message: "Nobody can call from it again, and the people still to call on it won’t be called. Its rows and what became of them stay here to read.",
  confirmLabel: "Archive", tone: "danger" as const });
async function archive(list: { id: string; name: string }, done: (list: ListDetail) => void) {
  try { done((await request<{ list: ListDetail }>(`${API}/${encodeURIComponent(list.id)}/archive`, "POST", {})).list); toast(`“${list.name}” archived`, { tone: "success", description: "Nobody can call from it any more." }); }
  catch (failure) { toastFailure(`“${list.name}” wasn’t archived`, failure); }
}

export function ListView({ id, outboundOn, onMatch, onChanged, children }: { id: string; outboundOn?: boolean; onMatch: () => void; onChanged: () => void; children?: ReactNode }) {
  const [poll, setPoll] = useState(2000);
  const resource = useResource<{ list: ListDetail }>(`${API}/${encodeURIComponent(id)}`, poll);
  const list = resource.data?.list;
  const transient = !!list && TRANSIENT.includes(list.state);
  useEffect(() => { if (list) setPoll(transient ? 2000 : 0); }, [list, transient]);
  const seen = useRef<ListState | null>(null);
  useEffect(() => { if (list && seen.current && seen.current !== list.state) onChanged(); if (list) seen.current = list.state; }, [list, onChanged]);
  const [tab, setTab] = useState<"accepted" | "rejected">("accepted");
  if (!list) return resource.error instanceof ApiError && resource.error.status === 404
    ? <NotFoundState title="This list isn’t here" message="It may have been removed, or the link is wrong." back={{ href: "/outreach", label: "Call lists" }} />
    : <Page composition="record" back={BACK} title="Call list"><Loading resource={resource} /></Page>;
  const replace = (next: ListDetail) => { resource.setData({ list: next }); onChanged(); };
  const done = list.state === "ready" || list.state === "archived";
  return <Page composition="record" back={BACK} title={list.name} state={<StateChip list={list} />}
    description={`${purposeWords(list.purpose)}${list.clientLabel ? ` for ${list.clientLabel}` : ""}. ${list.fileName}, ${megabytes(list.bytes)}, added ${day(list.createdAt)} by ${list.createdBy}.`}
    actions={<>
      {list.state === "mapping" && <Button variant="primary" onClick={onMatch}>Match columns</Button>}
      {list.rows.rejected > 0 && <a className={buttonClass({})} href={`${API}/${encodeURIComponent(list.id)}/rejected`} download>Download the rows with problems</a>}
      {list.state !== "processing" && list.state !== "archived" && <ArchiveButton list={list} onArchived={replace} />}
    </>}>
    <div className={own.stack}>
      <OutboundOff on={outboundOn} />
      {list.state === "uploaded" && <Progress indeterminate label="Reading the file’s first rows…" />}
      {list.state === "mapping" && <Alert tone="warning" title="Its columns aren’t matched yet">Say which column holds the name and the phone number, and what the list is for. Then every row is checked.</Alert>}
      {(list.state === "queued" || list.state === "processing") && <div className={styles.stack}>
        <Progress label={list.state === "queued" ? "Waiting to be checked" : stateWords(list)} value={list.rows.done} max={list.rows.total ?? Math.max(list.rows.done, 1)} indeterminate={list.rows.total === null} showValue={list.rows.total !== null} />
        <p className={styles.muted}>Nobody can call from it until the check finishes. {list.rows.done > 0 && `${count(list.rows.accepted)} people ready and ${count(list.rows.rejected)} rows with problems so far.`}</p>
      </div>}
      {list.state === "failed" && <Alert tone="danger" title="This file couldn’t be read">{list.error || "The file couldn’t be read."} Fix it in your spreadsheet and upload it again.</Alert>}
      {list.state === "archived" && <p className={styles.muted}>Archived: nobody can call from it any more.</p>}
      {done && <FiguresBand label="This list in numbers" pairs>
        <Figure name="Rows in the file" value={count(list.rows.total ?? list.rows.done)} />
        <Figure name="People" value={count(list.rows.accepted)} detail="Rows that can be called" pressed={tab === "accepted"} onPress={() => setTab("accepted")} />
        <Figure name="Left to call" value={count(list.remaining ?? 0)} detail="Not called yet, or being called now" />
        <Figure name="Rows with problems" value={count(list.rows.rejected)} tone={list.rows.rejected ? "attention" : "plain"} detail="Couldn’t be used" pressed={tab === "rejected"} onPress={() => setTab("rejected")} />
      </FiguresBand>}
      {done && list.customersRecorded > 0 && <p className={styles.muted}>{count(list.customersRecorded)} {list.customersRecorded === 1 ? "person was" : "people were"} added to Customers and consent as existing customers, from the customer reference column.</p>}
      {list.state === "ready" && children}
      {done && <Rows list={list} tab={tab} onTab={setTab} />}
    </div>
  </Page>;
}

function ArchiveButton({ list, onArchived }: { list: ListDetail; onArchived: (list: ListDetail) => void }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  return <Button loading={busy} onClick={async () => {
    if (!await confirm(ARCHIVE_CONFIRM(list))) return;
    setBusy(true); try { await archive(list, onArchived); } finally { setBusy(false); }
  }}>Archive</Button>;
}

function Rows({ list, tab, onTab }: { list: ListDetail; tab: "accepted" | "rejected"; onTab: (tab: "accepted" | "rejected") => void }) {
  const [reason, setReason] = useState<RowReason | "">("");
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ filter: tab, ...(tab === "rejected" && reason ? { reason } : {}), page: String(page) });
  const resource = useResource<ReportPage>(`${API}/${encodeURIComponent(list.id)}/rows?${query}`);
  const reasons = (Object.entries(list.rejectedBy) as [RowReason, number][]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const inactive = (Object.entries(list.inactiveNumbersBy) as [RowReason, number][]).filter(([, n]) => n > 0);
  const report = resource.data;
  const choose = (next: "accepted" | "rejected") => { onTab(next); setReason(""); setPage(1); };
  return <SettingsSection title={tab === "accepted" ? "People" : "Rows with problems"}
    description={tab === "accepted" ? "Everyone on the list who can be called. Row is the row in your spreadsheet." : "Rows left out, and why. Fix them in your spreadsheet and upload them as a new list."}>
    <div className={styles.stack}>
      <Segmented label="Show" value={tab} onValueChange={value => choose(value as "accepted" | "rejected")}
        options={[{ value: "accepted", label: `People (${count(list.rows.accepted)})` }, { value: "rejected", label: `Rows with problems (${count(list.rows.rejected)})` }]} />
      {tab === "accepted" && inactive.length > 0 && <p className={styles.muted}>Some people kept a number that won’t be called: {inactive.map(([r, n]) => `${count(n)} ${REASON(r)[0].toLowerCase()}`).join(", ")}. Their other number is called instead.</p>}
      <Table embedded stack caption={tab === "accepted" ? "People on the list" : "Rows with problems"} toolbar={tab === "rejected" && reasons.length > 1 && <ToolbarBand label="Filter rows with problems">
        <label className={own.filter}>Why<select className="fx-select fx-btn-sm" value={reason} onChange={e => { setReason(e.target.value as RowReason | ""); setPage(1); }}>
          <option value="">Every reason ({count(list.rows.rejected)})</option>{reasons.map(([r, n]) => <option key={r} value={r}>{REASON(r)[0]} ({count(n)})</option>)}</select></label>
      </ToolbarBand>}>
        <THead><Tr><Th numeric>Row</Th><Th>Name</Th><Th>Numbers</Th>{tab === "rejected" && <Th>Why it couldn’t be used</Th>}</Tr></THead>
        <TBody>{!report ? <Tr><Td colSpan={tab === "rejected" ? 4 : 3}><Loading resource={resource} shape="inline" /></Td></Tr>
          : !report.rows.length ? <TableEmpty columns={tab === "rejected" ? 4 : 3} bare headingLevel={3} filtered={!!reason}
            title={tab === "accepted" ? "Nobody on this list can be called." : reason ? "No row has this problem." : "Every row could be used."}
            hint={tab === "accepted" ? "Every row had a problem. Open Rows with problems to see why." : undefined}
            action={reason ? <button type="button" className="fx-btn fx-btn-sm" onClick={() => setReason("")}>Show every reason</button> : undefined} />
          : report.rows.map(row => <Tr key={row.row} data-status={row.status} data-row={row.row}>
            <Td numeric className={styles.mono}>{row.row}</Td>
            <Td>{row.name ?? <span className={styles.muted}>No name</span>}</Td>
            <Td><ul className={own.numbers}>{row.numbers.map((n, i) => <li key={i} data-active={n.active || undefined}><span className={styles.mono}>{n.display}</span>
              {!n.active && n.reason && <small>{REASON(n.reason)[0]}</small>}</li>)}</ul>
              {row.warnings.map(w => <small key={w} className={own.warning}>{w}</small>)}</Td>
            {tab === "rejected" && <Td>{row.reason && <b className={own.why}>{REASON(row.reason)[1]}</b>}{row.detail && !(row.reason && row.detail.includes(ROW_REASON_WORDS[row.reason])) && <span className={own.detail}>{row.detail}</span>}</Td>}
          </Tr>)}</TBody>
      </Table>
      {report && report.pages > 1 && <div className={styles.pager}>
        <button type="button" className="fx-btn fx-btn-sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>
        <span className={styles.muted}>Page {report.page} of {report.pages} · {count(report.total)} rows</span>
        <button type="button" className="fx-btn fx-btn-sm" disabled={page >= report.pages} onClick={() => setPage(p => p + 1)}>Next</button>
      </div>}
    </div>
  </SettingsSection>;
}

