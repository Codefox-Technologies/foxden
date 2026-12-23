"use client";

import NextLink from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/toast-store";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Button } from "@/packages/brand/react/controls";
import { Segmented } from "@/packages/brand/react/Filter";
import { Icon } from "@/packages/brand/react/icons";
import { SearchInput } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { Pagination } from "@/packages/brand/react/Navigation";
import { IdentCell, Table, TableEmpty, TableSkeleton, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import type { ClientOption, ContactDetail, ContactSummary } from "@/lib/contacts/contacts";
import { errorMessage, request } from "../admin/ui";
import { Page } from "../components/Page";
import { EmptyState, LoadFailed } from "../components/States";
import { CallButton } from "../components/CallButton";
import { ContactDialog, NewContactButton } from "./ContactDialog";
import { callerHref } from "../calls/caller-links";
import { ENDED, plural, when } from "./words";
import styles from "./Contacts.module.css";

type Answer = { contacts: ContactSummary[]; total: number; page: number; pageSize: number; clients: ClientOption[] };
const COLUMNS = 4;

/** The page number is in the address, the search is not: a number someone looked for never sits in a URL. */
export default function ContactsList({ canArchive = false }: { canArchive?: boolean }) {
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<(Answer & { key: string }) | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [version, setVersion] = useState(0);
  const [restoring, setRestoring] = useState<string | null>(null);
  async function restore(c: ContactSummary) {
    setRestoring(c.id);
    try { await request(`/api/contacts/${encodeURIComponent(c.id)}/restore`, "POST", {}); toast(`${c.name} restored`, { tone: "success", description: "Back on the Contacts list, with their name on their numbers." }); setVersion(v => v + 1); }
    catch (error) { toast(`${c.name} not restored`, { tone: "danger", description: errorMessage(error) }); }
    finally { setRestoring(null); }
  }

  const confirm = useConfirm();
  const [editing, setEditing] = useState<ContactDetail | null>(null);
  async function open(id: string) {
    try {
      const { contact } = await request<{ contact: ContactDetail }>(`/api/contacts/${encodeURIComponent(id)}`);
      if (contact.archived) setArchived(true); else setEditing(contact);
    } catch (error) { toast("Contact not opened", { tone: "danger", description: errorMessage(error) }); }
  }
  async function archive(c: ContactDetail) {
    if (!(await confirm({ title: `Archive ${c.name}?`, confirmLabel: "Archive", tone: "danger",
      message: "They leave the Contacts list and their name stops showing on their numbers. Their calls stay. Their numbers can then be saved on another contact." }))) return;
    try { await request(`/api/contacts/${encodeURIComponent(c.id)}/archive`, "POST", {}); toast(`${c.name} archived`, { tone: "success" }); setEditing(null); setVersion(v => v + 1); }
    catch (error) { toast(`${c.name} not archived`, { tone: "danger", description: errorMessage(error) }); }
  }
  const linked = useSearchParams().get("contact");
  useEffect(() => { if (linked) { void open(linked); history.replaceState(null, "", location.pathname); } }, [linked]);

  useEffect(() => { const p = Number(new URLSearchParams(location.search).get("page")); if (p > 1) setPage(Math.floor(p)); }, []);
  useEffect(() => { const timer = setTimeout(() => { setQuery(typed.trim()); setPage(1); }, 250); return () => clearTimeout(timer); }, [typed]);
  const key = JSON.stringify([query, page, archived, version]);
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    request<Answer>("/api/contacts/search", "POST", { page, archived, ...(query ? { query } : {}) }, controller.signal)
      .then(answer => { if (!controller.signal.aborted) setData({ ...answer, key }); })
      .catch(failure => { if (!controller.signal.aborted) setError(failure); });
    return () => controller.abort();
  }, [query, page, archived, version, key]);
  useEffect(() => { history.replaceState(null, "", page > 1 ? `?page=${page}` : location.pathname); }, [page]);

  const searching = !!query || archived;
  const busy = !!data && data.key !== key && !error;
  const rows = data?.contacts ?? null;
  const from = data && data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? from + data.contacts.length - Math.min(1, data.contacts.length) : 0;
  const clear = () => { setTyped(""); setQuery(""); setArchived(false); setPage(1); };
  const pageHref = (p: number) => `?page=${p}`;
  const goTo = (p: number) => (event: React.MouseEvent) => { event.preventDefault(); setPage(p); window.scrollTo({ top: 0 }); };
  const description = !data ? "Everyone your centre has saved, with their numbers."
    : archived ? `${plural(data.total, "archived contact")}.` : query ? (data.total ? `${plural(data.total, "contact")} match.` : "No contacts match.") : `${plural(data.total, "contact")} your centre has saved.`;

  return <Page composition="collection" className={styles.page} title="Contacts" description={description}
    actions={<NewContactButton clients={data?.clients} onSaved={() => setVersion(v => v + 1)} />}
    band={<ToolbarBand label="Find a contact">
      <SearchInput data-fx-search aria-label="Search contacts" placeholder="Search by name, company or number" value={typed} onValueChange={setTyped}
        loading={busy} size="sm" />
      <Segmented label="Which contacts" size="sm" value={archived ? "archived" : "saved"} onValueChange={v => { setArchived(v === "archived"); setPage(1); }}
        options={[{ value: "saved", label: "Saved" }, { value: "archived", label: "Archived" }]} />
    </ToolbarBand>}>
    {error && !data ? <LoadFailed title="Contacts didn’t load" message={errorMessage(error)} onRetry={() => setVersion(v => v + 1)} />
      : data && !data.total && !searching ? <EmptyState title="No contacts yet"
        hint="Save the people your centre calls, with their numbers. Their name then shows instead of a number, and you can call them from here."
        action={<NewContactButton clients={data.clients} onSaved={() => setVersion(v => v + 1)} />} />
      : <>
        <Table caption="Contacts" stack aria-busy={!rows || busy || undefined}>
          <THead><Tr><Th>Name</Th><Th>Numbers</Th><Th>Last call</Th><Th align="end"><span className="fx-sr-only">{archived ? "Restore" : "Call"}</span></Th></Tr></THead>
          <TBody>{error ? <tr><td colSpan={COLUMNS}><LoadFailed bare title="Contacts didn’t load" message={errorMessage(error)} onRetry={() => setVersion(v => v + 1)} /></td></tr>
            : !rows ? <TableSkeleton columns={COLUMNS} rows={6} label="Loading contacts" />
            : !rows.length ? <TableEmpty columns={COLUMNS} filtered title={archived && !query ? "No archived contacts" : "No contacts match"}
              hint={query ? `Nobody saved has “${query}” in their name, company or numbers.` : `A contact a team lead or a manager archives shows here${canArchive ? ", and can be restored" : ""}.`}
              action={<Button size="sm" onClick={clear}>Clear search</Button>} />
            : rows.map(c => <Tr key={c.id}>
              <Td><IdentCell lead={<Avatar name={c.name} person={c.id} size="sm" />}
                title={c.archived ? c.name : <button type="button" className={`fx-link ${styles.rowLink}`} onClick={() => void open(c.id)}>{c.name}</button>}
                titleText={c.name} sub={[c.company, data!.clients.length > 1 ? c.clientLabel : null].filter(Boolean).join(" · ") || undefined} /></Td>
              <Td label="Numbers"><ul className={styles.numberList}>{c.numbers.map(n => <li key={n.e164}>
                <span className={styles.mono}>{n.display}</span><span className={styles.muted}>{n.label}</span></li>)}</ul></Td>
              <Td label="Last call">{c.lastCall ? <span className={styles.lastCall}>
                <Link asChild><NextLink href={callerHref(c.lastCall.interactionId)}>{when(c.lastCall.startedAt)}</NextLink></Link>
                <span className={styles.ended}><Icon name={c.lastCall.direction === "outbound" ? "phone-outgoing" : "phone-incoming"} size={14} /><span className="fx-sr-only">{c.lastCall.direction === "outbound" ? "We called. " : "They called. "}</span>{ENDED[c.lastCall.contact]}</span>
              </span> : <span className={styles.muted}>No calls yet</span>}</Td>
              <Td align="end">{!c.archived ? c.numbers[0] && <CallButton number={c.numbers[0].display} name={c.name} clientId={c.clientId} />
                : canArchive && <Button size="sm" leading={<Icon name="archive-restore" />} loading={restoring === c.id} disabled={!!restoring}
                  aria-label={`Restore ${c.name}`} onClick={() => void restore(c)}>Restore</Button>}</Td>
            </Tr>)}</TBody>
        </Table>
        {data && data.total > data.pageSize && <Pagination from={from} to={to} total={data.total}
          prevHref={page > 1 ? pageHref(page - 1) : null} nextHref={page * data.pageSize < data.total ? pageHref(page + 1) : null}
          onClickCapture={event => { const a = (event.target as Element).closest("a[rel]"); if (!a || a.getAttribute("aria-disabled")) return;
            goTo(a.getAttribute("rel") === "next" ? page + 1 : page - 1)(event); }} />}
      </>}
    {editing && <ContactDialog open onOpenChange={next => { if (!next) setEditing(null); }} contact={editing}
      onArchive={canArchive ? () => void archive(editing) : undefined} onSaved={() => { setEditing(null); setVersion(v => v + 1); }} />}
  </Page>;
}
