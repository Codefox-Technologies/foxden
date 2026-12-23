import { SettingsPage } from "@/components/config/SettingsPage";
import { settingsInAdmin } from "@/lib/in-admin";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { MEMBERSHIP_COPY, ROLE_COPY, STATUS_COPY } from "@codefox/shared/access/copy.ts";
import { DIRECTORY_COPY } from "@codefox/shared/access/directory.ts";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { scimDark } from "@/lib/scim/dark";
import { listPeople, PEOPLE_KINDS, PEOPLE_SOURCES, PEOPLE_STATUSES, peopleDirectory, type PeopleQuery, type PersonRow } from "@/lib/people/service";
import { Person } from "@/packages/brand/react/Avatar";
import { EmptyState } from "@/packages/brand/react/feedback";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { Directory } from "./Directory";
import { ActiveButton, InviteForm, RoleButton } from "./PeopleForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "People" };

const PATH = "/settings/people";
const ROLES = ["admin", "member"] as const;

const FACETS: FilterFacet[] = [
  { name: "kind", label: "Kind", anyLabel: "Everyone", options: [{ value: "member", label: "Members" }, { value: "guest", label: "Guests" }] },
  { name: "role", label: "Access", anyLabel: "Any level", options: ROLES.map((r) => ({ value: r, label: ROLE_COPY[r].label })) },
  { name: "status", label: "Status", anyLabel: "Any status", options: PEOPLE_STATUSES.map((s) => ({ value: s, label: STATUS_COPY[s].label })) },
  { name: "source", label: "Managed by", anyLabel: "Anyone", options: [{ value: "scim", label: "SCIM" }, { value: "sechura", label: "Sechura" }] },
];

/** Only what SCIM did is undone by SCIM. */
function scimNote(p: PersonRow): string | undefined {
  if (!p.scim.managed) return undefined;
  if (p.status === "deactivated")
    return p.scim.deactivatedByScim
      ? "Deactivated by SCIM. Reactivating here is your call; if the identity provider still has them disabled, it can deactivate them again."
      : "Deactivated in Sechura, so SCIM won't reactivate them; only a manager here can.";
  return "SCIM manages them, and never reactivates someone deactivated here.";
}

/** Admins only: for anyone else the page doesn't exist. */
export default async function PeoplePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor(PATH);
  const managed = settingsInAdmin().people;
  if (managed) redirect(managed);
  const sp = await searchParams;
  const query: PeopleQuery = {
    q: textParam(sp.q),
    kind: enumParam(sp.kind, PEOPLE_KINDS),
    role: enumParam(sp.role, ROLES),
    status: enumParam(sp.status, PEOPLE_STATUSES),
    source: enumParam(sp.source, PEOPLE_SOURCES),
  };
  const cursor = textParam(sp.cursor) ?? null;
  let page: Awaited<ReturnType<typeof listPeople>>;
  try {
    page = await withReadSnapshot((tx) => listPeople(tx, actor, { ...query, cursor }));
  } catch (e) {
    if (isDomainError(e) && e.code === "not_found") notFound();
    if (isDomainError(e) && e.code === "validation") redirect(hrefWith(PATH, { ...query }));
    throw e;
  }
  const filtered = Object.values(query).some(Boolean);
  const directory = peopleDirectory();
  const values = { kind: query.kind ?? "", role: query.role ?? "", status: query.status ?? "", source: query.source ?? "" };

  return (
    <SettingsPage className="wl-settings" title={MEMBERSHIP_COPY.peopleTitle} description={MEMBERSHIP_COPY.peopleBlurb}>

      <section className="fx-card wl-settings-card" aria-labelledby="people-invite">
        <h2 id="people-invite" className="wl-section-title">{MEMBERSHIP_COPY.inviteTitle}</h2>
        {directory ? (
          <>
            <p>{DIRECTORY_COPY.blurb}</p>
            <p><a className="fx-btn" href={directory.adminUrl}>{DIRECTORY_COPY.open}</a></p>
          </>
        ) : <InviteForm />}
      </section>

      <section aria-labelledby="people-list">
        <h2 id="people-list" className="wl-section-title">{MEMBERSHIP_COPY.membersTitle} and guests</h2>
        <form method="get" action={PATH} className="wl-people-bar" role="search">
          <input className="fx-input" type="search" name="q" defaultValue={query.q ?? ""} placeholder="Search names and addresses" aria-label="Search people" data-fx-search />
          <FilterMenu facets={FACETS} defaultValue={values} submitOnChange />
          <button className="fx-btn fx-btn-sm" type="submit">Search</button>
        </form>
        {page.rows.length === 0 ? (
          <EmptyState headingLevel={3} filtered={filtered} title={filtered ? "Nobody matches" : "Nobody here yet"} hint={filtered ? "Clear a filter or the search." : "Add someone above."} />
        ) : (
          <div className="fx-table-wrap">
            <table className="fx-table fx-table-stack" aria-label="People">
              <thead>
                <tr>
                  <th scope="col">{MEMBERSHIP_COPY.columnPerson}</th>
                  <th scope="col">{MEMBERSHIP_COPY.columnRole}</th>
                  <th scope="col">{MEMBERSHIP_COPY.columnStatus}</th>
                  <th scope="col">Last sign-in</th>
                  <th scope="col"><span className="fx-sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {page.rows.map((p) => (
                  <tr key={p.id}>
                    <td className="fx-cell-primary">
                      <Person name={p.name} detail={p.email} />
                      {scimNote(p) && <span className="wl-people-note">{scimNote(p)}</span>}
                    </td>
                    <td>
                      {p.kind === "guest" ? <span className="fx-chip fx-chip-quiet">Guest</span>
                        : <span className={`fx-chip${p.role === "admin" ? " fx-chip-accent" : ""}`}>{ROLE_COPY[p.role ?? "member"].chip}</span>}
                      {p.onlyAdmin && <> <span className="fx-chip fx-chip-warn">{MEMBERSHIP_COPY.lastAdminRow}</span></>}
                      {p.scim.managed && <> <span className="fx-chip fx-chip-quiet" title="Added and kept in step by your identity provider">SCIM</span></>}
                      {p.self && <> <span className="wl-muted">{MEMBERSHIP_COPY.selfNote}</span></>}
                    </td>
                    <td className="fx-cell-end"><span className={`fx-chip ${p.status === "active" ? "fx-chip-good" : "fx-chip-quiet"}`}>{STATUS_COPY[p.status].label}</span></td>
                    <td className="wl-people-when">{p.lastSignedInAt ? <LocalTime at={p.lastSignedInAt} zone={false} /> : <span className="wl-muted">Never</span>}</td>
                    <td>
                      <div className="wl-people-actions">
                        {p.kind === "member" && !(p.onlyAdmin && p.role === "admin") && <RoleButton id={p.id} name={p.name} role={p.role ?? "member"} />}
                        {!p.onlyAdmin && <ActiveButton id={p.id} name={p.name} active={p.status === "active"} note={p.scim.managed ? "SCIM won't reactivate them; only a manager here can." : undefined} />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <nav className="wl-row" aria-label="Pages">
          {cursor && <Link className="fx-btn fx-btn-ghost fx-btn-sm" href={hrefWith(PATH, { ...query })}>First page</Link>}
          <span className="wl-spacer" />
          {page.nextCursor && <Link className="fx-btn fx-btn-sm" href={hrefWith(PATH, { ...query, cursor: page.nextCursor })}>Next page</Link>}
        </nav>
      </section>

      {!scimDark() && <Directory actor={actor} />}
    </SettingsPage>
  );
}
